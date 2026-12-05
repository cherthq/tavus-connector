import { Pool, type PoolClient } from "pg";

export type Collection = "setups" | "bindings" | "calls";
export interface RecordValue {
  id: string;
  [key: string]: unknown;
}
export interface Store {
  onLoss?(listener: () => void): void;
  get<T extends RecordValue>(
    collection: Collection,
    id: string,
  ): Promise<T | undefined>;
  put<T extends RecordValue>(collection: Collection, value: T): Promise<void>;
  list<T extends RecordValue>(collection: Collection): Promise<T[]>;
  /** Nonterminal calls only, so hot paths do not read every call ever made. */
  openCalls<T extends RecordValue>(): Promise<T[]>;
  /** Whether any call, terminal or not, already accepted this callback digest. */
  callbackSeen(digest: string): Promise<boolean>;
  delete(collection: Collection, id: string): Promise<void>;
  mutate<T extends RecordValue>(
    collection: Collection,
    id: string,
    fn: (value: T) => T,
  ): Promise<T>;
  /** Atomic global call-id dedupe and one nonterminal call per binding; a nonterminal claim needs a ready binding. */
  claimCall<T extends RecordValue>(
    value: T & { bindingId: string; terminal: boolean },
  ): Promise<boolean>;
  saveSetupKey(
    setupId: string,
    bindingId: string,
    sealed: string,
  ): Promise<void>;
  close(): Promise<void>;
}
export class MemoryStore implements Store {
  private readonly rows = new Map<Collection, Map<string, RecordValue>>();
  private table(c: Collection) {
    let rows = this.rows.get(c);
    if (!rows) {
      rows = new Map();
      this.rows.set(c, rows);
    }
    return rows;
  }
  async get<T extends RecordValue>(c: Collection, id: string) {
    return structuredClone(this.table(c).get(id)) as T | undefined;
  }
  async put<T extends RecordValue>(c: Collection, v: T) {
    this.table(c).set(v.id, structuredClone(v));
  }
  async list<T extends RecordValue>(c: Collection) {
    return structuredClone([...this.table(c).values()]) as T[];
  }
  async openCalls<T extends RecordValue>() {
    return structuredClone(
      [...this.table("calls").values()].filter((c) => c.terminal === false),
    ) as T[];
  }
  async callbackSeen(digest: string) {
    return [...this.table("calls").values()].some(
      (c) =>
        Array.isArray(c.callbackDigests) && c.callbackDigests.includes(digest),
    );
  }
  async delete(c: Collection, id: string) {
    this.table(c).delete(id);
  }
  async mutate<T extends RecordValue>(
    c: Collection,
    id: string,
    fn: (value: T) => T,
  ) {
    const value = this.table(c).get(id);
    if (!value) throw new Error("record_missing");
    const result = fn(structuredClone(value) as T);
    this.table(c).set(id, structuredClone(result));
    return structuredClone(result);
  }
  async claimCall<T extends RecordValue>(
    v: T & { bindingId: string; terminal: boolean },
  ) {
    if (
      this.table("calls").has(v.id) ||
      (!v.terminal &&
        this.table("bindings").get(v.bindingId)?.status !== "ready") ||
      [...this.table("calls").values()].some(
        (row) => row.bindingId === v.bindingId && row.terminal === false,
      )
    )
      return false;
    await this.put("calls", v);
    return true;
  }
  async saveSetupKey(setupId: string, bindingId: string, sealed: string) {
    const b = this.table("bindings").get(bindingId);
    const s = this.table("setups").get(setupId);
    if (
      !b ||
      !s ||
      s.bindingId !== bindingId ||
      ["disconnecting", "disconnected"].includes(String(b.status))
    )
      throw new Error("connection_disabled");
    s.pendingKey = sealed;
  }
  async close() {}
}
export class PostgresStore implements Store {
  private lock: PoolClient | undefined;
  private available = true;
  private closing = false;
  private lossListeners: Array<() => void> = [];
  constructor(private readonly pool: Pool) {
    // pg evicts failed idle connections. Handle the event so driver internals and
    // connection options can never reach an uncaught-error dump.
    pool.on("error", () => {});
  }
  onLoss(listener: () => void) {
    this.lossListeners.push(listener);
  }
  private assertAvailable() {
    if (!this.available || this.closing) throw new Error("store_unavailable");
  }

  static async connect(url: string) {
    const s = new PostgresStore(new Pool({ connectionString: url, max: 5 }));
    try {
      await s.initialize();
      return s;
    } catch (error) {
      await s.close();
      throw error;
    }
  }
  private async initialize() {
    // Dedicated session lock prevents overlapping connector processes from stealing relay ownership.
    this.lock = await this.pool.connect();
    this.lock.on("error", () => {
      if (this.closing) return;
      this.available = false;
      for (const listener of this.lossListeners) listener();
    });
    const lock = await this.lock.query(
      "SELECT pg_try_advisory_lock(183746, 22941) AS acquired",
    );
    if (!lock.rows[0]?.acquired) throw new Error("connector_already_running");
    await this.pool.query(`CREATE TABLE IF NOT EXISTS tavus_connector_records (
   collection text NOT NULL CHECK (collection IN ('setups','bindings','calls')), id text NOT NULL,
   data jsonb NOT NULL, PRIMARY KEY(collection,id));
   CREATE UNIQUE INDEX IF NOT EXISTS tavus_one_active_call ON tavus_connector_records ((data->>'bindingId'))
   WHERE collection='calls' AND data->>'terminal'='false';
   CREATE INDEX IF NOT EXISTS tavus_callback_digests ON tavus_connector_records USING gin ((data->'callbackDigests'))
   WHERE collection='calls';
   CREATE UNIQUE INDEX IF NOT EXISTS tavus_one_binding_per_line ON tavus_connector_records ((data->>'projectId'), (data->>'lineId'))
   WHERE collection='bindings' AND data->>'status'<>'disconnected';
   ALTER TABLE tavus_connector_records ENABLE ROW LEVEL SECURITY;
   REVOKE ALL ON tavus_connector_records FROM PUBLIC;
   DO $$ BEGIN
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE 'REVOKE ALL ON tavus_connector_records FROM anon'; END IF;
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE 'REVOKE ALL ON tavus_connector_records FROM authenticated'; END IF;
   END $$`);
  }
  async get<T extends RecordValue>(c: Collection, id: string) {
    this.assertAvailable();
    const r = await this.pool.query(
      "SELECT data FROM tavus_connector_records WHERE collection=$1 AND id=$2",
      [c, id],
    );
    return r.rows[0]?.data as T | undefined;
  }
  async put<T extends RecordValue>(c: Collection, v: T) {
    this.assertAvailable();
    await this.pool.query(
      "INSERT INTO tavus_connector_records(collection,id,data) VALUES($1,$2,$3) ON CONFLICT(collection,id) DO UPDATE SET data=EXCLUDED.data",
      [c, v.id, JSON.stringify(v)],
    );
  }
  async list<T extends RecordValue>(c: Collection) {
    this.assertAvailable();
    const r = await this.pool.query(
      "SELECT data FROM tavus_connector_records WHERE collection=$1",
      [c],
    );
    return r.rows.map((row) => row.data as T);
  }
  async openCalls<T extends RecordValue>() {
    this.assertAvailable();
    // Matches the tavus_one_active_call partial index predicate.
    const r = await this.pool.query(
      "SELECT data FROM tavus_connector_records WHERE collection='calls' AND data->>'terminal'='false'",
    );
    return r.rows.map((row) => row.data as T);
  }
  async callbackSeen(digest: string) {
    this.assertAvailable();
    const r = await this.pool.query(
      "SELECT 1 FROM tavus_connector_records WHERE collection='calls' AND data->'callbackDigests' ? $1 LIMIT 1",
      [digest],
    );
    return r.rowCount === 1;
  }
  async delete(c: Collection, id: string) {
    this.assertAvailable();
    await this.pool.query(
      "DELETE FROM tavus_connector_records WHERE collection=$1 AND id=$2",
      [c, id],
    );
  }
  async mutate<T extends RecordValue>(
    c: Collection,
    id: string,
    fn: (value: T) => T,
  ) {
    this.assertAvailable();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const row = await client.query(
        "SELECT data FROM tavus_connector_records WHERE collection=$1 AND id=$2 FOR UPDATE",
        [c, id],
      );
      if (!row.rows[0]) throw new Error("record_missing");
      const next = fn(row.rows[0].data as T);
      await client.query(
        "UPDATE tavus_connector_records SET data=$3 WHERE collection=$1 AND id=$2",
        [c, id, JSON.stringify(next)],
      );
      await client.query("COMMIT");
      return next;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async claimCall<T extends RecordValue>(
    v: T & { bindingId: string; terminal: boolean },
  ) {
    this.assertAvailable();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Hold the binding row so a disconnect cannot finish between this check and the insert;
      // a call claimed after the grant is revoked could never be cleaned up. Tombstones skip it.
      if (!v.terminal) {
        const b = await client.query(
          "SELECT data->>'status' AS status FROM tavus_connector_records WHERE collection='bindings' AND id=$1 FOR SHARE",
          [v.bindingId],
        );
        if (b.rows[0]?.status !== "ready") {
          await client.query("ROLLBACK");
          return false;
        }
      }
      const r = await client.query(
        "INSERT INTO tavus_connector_records(collection,id,data) VALUES('calls',$1,$2) ON CONFLICT DO NOTHING RETURNING id",
        [v.id, JSON.stringify(v)],
      );
      await client.query("COMMIT");
      return r.rowCount === 1;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async saveSetupKey(setupId: string, bindingId: string, sealed: string) {
    this.assertAvailable();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const row = await client.query(
        "SELECT data FROM tavus_connector_records WHERE collection='bindings' AND id=$1 FOR SHARE",
        [bindingId],
      );
      if (
        !row.rows[0] ||
        ["disconnecting", "disconnected"].includes(row.rows[0].data.status)
      )
        throw new Error("connection_disabled");
      const r = await client.query(
        "UPDATE tavus_connector_records SET data=jsonb_set(data,'{pendingKey}',$3::jsonb) WHERE collection='setups' AND id=$1 AND data->>'bindingId'=$2",
        [setupId, bindingId, JSON.stringify(sealed)],
      );
      if (r.rowCount !== 1) throw new Error("session_expired");
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    if (this.lock) {
      const lock = this.lock;
      this.lock = undefined;
      try {
        if (this.available)
          await lock.query("SELECT pg_advisory_unlock(183746,22941)");
      } catch {
        /* Connection loss already released its advisory lock. */
      } finally {
        lock.release(true);
      }
    }
    await this.pool.end();
  }
}
/** Serializes mutations for one local owner. Store's call constraints remain authoritative. */
export class Serial {
  private pending = new Map<string, Promise<unknown>>();
  async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const before = this.pending.get(id) ?? Promise.resolve();
    const work = before.catch(() => {}).then(fn);
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      if (this.pending.get(id) === work) this.pending.delete(id);
    }
  }
}
