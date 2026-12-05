import { randomBytes, createHash } from "node:crypto";
import {
  Budget,
  systemClock,
  acceptFor,
  declineFor,
  rebaseDecision,
  scopeOf,
  sameScope,
  type Incoming,
  type Decision,
  type Receipt,
  type Lifecycle,
  type Cancel,
} from "./chert/protocol.js";
import type { RelayHandler } from "./chert/relay.js";
import { ChertError, type CallReadiness } from "./chert/control.js";
import { TavusClient, TavusError, verifyCallback } from "./tavus/client.js";
import type { Media, MediaHandle } from "./media/process.js";
import { identities, type MediaRooms } from "./media/rooms.js";
import { Serial, type Store } from "./store.js";
import { Sealer, fieldAad } from "./seal.js";
import type { Binding, CallRecord } from "./models.js";
import type { SetupService } from "./setup.js";
import type { Logger } from "./log.js";
export interface CallsConfig {
  enabled: boolean;
  maxSeconds: number;
  publicOrigin: string;
  /** How long a live call survives transient Chert poll failures. */
  observeGraceMs?: number;
}
/** Network, server and rate-limit refusals can clear on the next poll; others are authoritative. */
const transientChert = (error: unknown) =>
  error instanceof ChertError &&
  (error.kind === "network" ||
    error.kind === "server" ||
    error.kind === "rate_limited");
export class Calls {
  private readonly serial = new Serial();
  private readonly offers = new Serial();
  private readonly handles = new Map<string, MediaHandle>();
  private readonly preparing = new Map<string, Promise<Decision>>();
  private readonly cleanup = new Map<string, Promise<void>>();
  private readonly watching = new Set<string>();
  private stopped = false;
  constructor(
    private store: Store,
    private setup: SetupService,
    private tavus: TavusClient,
    private seal: Sealer,
    private rooms: MediaRooms,
    private media: Media,
    private config: CallsConfig,
    private log: Logger,
  ) {}
  handler(bindingId: string): RelayHandler {
    return {
      incoming: (f) => this.incoming(bindingId, f),
      committed: async (f) => this.committed(f),
      lifecycle: async (f) => this.lifecycle(f),
      cancel: async (f) => this.cancel(f),
    };
  }
  private async update(id: string, fn: (c: CallRecord) => void) {
    return this.serial.run(id, async () => {
      const c = await this.store.get<CallRecord>("calls", id);
      if (!c) return;
      fn(c);
      await this.store.put("calls", c);
      return c;
    });
  }
  private async eligible(bindingId: string, f: Incoming) {
    const b = await this.store.get<Binding>("bindings", bindingId);
    if (
      !this.config.enabled ||
      this.stopped ||
      b?.status !== "ready" ||
      !b.scope ||
      !b.tavusKey ||
      !b.palId ||
      !b.faceId ||
      !f.media.video ||
      !sameScope(b.scope, f, false) ||
      f.from?.type !== "phone_number" ||
      this.seal.open(b.phone, fieldAad(b.id, "phone")) !== f.from.value
    )
      throw new Error("forbidden");
    const token = await this.setup.token(b.id);
    const [lines, allowance] = await Promise.all([
      this.setup.control.lines(token, b.projectId),
      this.setup.control.allowance(token, b.projectId),
    ]);
    const line = lines.find((l) => l.id === b.lineId);
    if (
      !line ||
      (line.status !== "available" && line.current_call_id !== f.call_id) ||
      (line.current_call_id && line.current_call_id !== f.call_id) ||
      !(line.supports_audio && line.supports_video)
    )
      throw new Error("line_unavailable");
    if (!allowance) throw new Error("allowance_unknown");
    const minutes =
      typeof allowance.minutes_left === "number"
        ? allowance.minutes_left
        : allowance.trial_minutes_left;
    if (
      allowance.shared !== false &&
      (typeof minutes !== "number" || minutes <= 0)
    )
      throw new Error("allowance_exhausted");
    return {
      b,
      seconds: Math.min(
        this.config.maxSeconds,
        typeof minutes === "number"
          ? Math.floor(minutes * 60)
          : this.config.maxSeconds,
      ),
    };
  }
  async incoming(bindingId: string, f: Incoming): Promise<Decision> {
    return this.offers.run(f.call_id, () => this.offer(bindingId, f));
  }
  private async offer(bindingId: string, f: Incoming): Promise<Decision> {
    const previous = await this.store.get<CallRecord>("calls", f.call_id);
    if (previous) {
      const binding = await this.store.get<Binding>("bindings", bindingId);
      if (this.stopped || !this.config.enabled || binding?.status !== "ready")
        return declineFor(f, "forbidden");
      if (
        previous.bindingId !== bindingId ||
        previous.requestId !== f.request_id ||
        !sameScope(previous.scope, f, false) ||
        previous.callerDigest !==
          this.seal.digest(JSON.stringify(f.from), "call-caller") ||
        !f.media.video
      )
        return declineFor(f, "request_conflict");
      const work = this.preparing.get(f.call_id);
      if (work) return rebaseDecision(await work, f);
      if (
        previous.decision &&
        !previous.terminal &&
        ["accepted", "active"].includes(previous.state)
      )
        return rebaseDecision(
          JSON.parse(
            this.seal.open(
              previous.decision,
              fieldAad(previous.id, "decision"),
            ),
          ) as Decision,
          f,
        );
      return declineFor(f, previous.terminal ? "terminal" : "cleanup_pending");
    }
    let budget: Budget;
    try {
      budget = new Budget(systemClock, f);
      budget.assert(true);
    } catch {
      return declineFor(f, "invalid_deadline");
    }
    let prepared: Awaited<ReturnType<Calls["eligible"]>>;
    try {
      prepared = await within(
        this.eligible(bindingId, f),
        budget.remaining(true),
      );
      budget.assert(true);
    } catch {
      return declineFor(f, "forbidden");
    }
    const { b } = prepared;
    const seconds = Math.min(
      prepared.seconds,
      Math.floor((f.resource_expires_at - budget.serverNow()) / 1000),
    );
    if (seconds < 1) return declineFor(f, "deadline_exceeded");
    const c: CallRecord = {
      id: f.call_id,
      bindingId,
      requestId: f.request_id,
      scope: scopeOf(f),
      createdAt: Date.now(),
      expiresAt: Math.min(f.resource_expires_at, Date.now() + seconds * 1000),
      state: "claimed",
      terminal: false,
      preparing: true,
      callerDigest: this.seal.digest(JSON.stringify(f.from), "call-caller"),
      conversationName: `chert-tavus-${f.call_id}`,
      roomName: identities(f.call_id).roomName,
      tavusKey: this.seal.seal(
        this.seal.open(b.tavusKey!, fieldAad(b.id, "tavusKey")),
        fieldAad(f.call_id, "tavusKey"),
      ),
      callbackSecret: this.seal.seal(
        randomBytes(32).toString("hex"),
        fieldAad(f.call_id, "callbackSecret"),
      ),
    };
    if (!(await this.store.claimCall(c)))
      return declineFor(f, "agent_capacity_exhausted");
    const work = this.prepare(c, b, f, budget, seconds);
    this.preparing.set(c.id, work);
    try {
      return await within(work, budget.remaining(true));
    } catch {
      await this.end(c.id, "preparation_failed");
      return declineFor(f, "preparation_failed");
    } finally {
      this.preparing.delete(c.id);
    }
  }
  private async prepare(
    c: CallRecord,
    b: Binding,
    f: Incoming,
    budget: Budget,
    seconds: number,
  ): Promise<Decision> {
    try {
      budget.assert(true);
      const currentBinding = await this.store.get<Binding>("bindings", b.id);
      if (
        currentBinding?.status !== "ready" ||
        currentBinding.palId !== b.palId ||
        currentBinding.tavusKey !== b.tavusKey
      )
        throw new Error("connection_changed");
      await this.update(c.id, (row) => {
        if (row.state !== "claimed") throw new Error("cancelled");
        row.state = "creating";
        row.creationStarted = true;
      });
      const conversation = await this.tavus.createConversation(
        this.seal.open(c.tavusKey!, fieldAad(c.id, "tavusKey")),
        {
          palId: b.palId!,
          faceId: b.faceId!,
          name: c.conversationName,
          ...(b.memoryEnabled
            ? {
                participantTag: this.seal.digest(
                  b.ownerDigest,
                  "tavus-participant",
                ),
              }
            : {}),
          callbackUrl: new URL(
            "/webhooks/tavus",
            this.config.publicOrigin,
          ).toString(),
          callbackSecret: this.seal.open(
            c.callbackSecret!,
            fieldAad(c.id, "callbackSecret"),
          ),
          maxDurationSeconds: seconds,
        },
      );
      const recorded = await this.update(c.id, (row) => {
        row.conversationId = conversation.id;
        row.creationSettled = true;
        if (row.state === "creating") row.state = "preparing";
      });
      if (recorded?.state !== "preparing") throw new Error("cancelled");
      budget.assert(true);
      const room = await this.rooms.create({
        callId: c.id,
        expiresAt: c.expiresAt,
      });
      // A timeout/cancel can race a successful room create; cleanup must delete the deterministic room again.
      await this.update(c.id, (row) => {
        row.roomDeleted = false;
      });
      if (
        (await this.store.get<CallRecord>("calls", c.id))?.state !== "preparing"
      )
        throw new Error("cancelled");
      budget.assert(true);
      const handle = await this.media.start({
        callId: c.id,
        conversationUrl: conversation.url,
        meetingToken: conversation.meetingToken,
        ...room,
        expiresAt: c.expiresAt,
      });
      this.handles.set(c.id, handle);
      void handle.ended
        .then(() => this.end(c.id, "media_ended"))
        .catch(() => this.log.error("cleanup_failed", { call_id: c.id }));
      await handle.ready;
      budget.assert(true);
      const current = await this.store.get<Binding>("bindings", b.id);
      if (current?.status !== "ready") throw new Error("revoked");
      const decision = acceptFor(f, {
        livekitUrl: room.livekitUrl,
        participantToken: room.participantToken,
        remoteParticipantIdentity: room.agentIdentity,
        sessionExpiresAt: c.expiresAt,
      });
      await this.update(c.id, (row) => {
        if (row.state !== "preparing") throw new Error("cancelled");
        row.state = "accepted";
        row.acceptedAt = Date.now();
        row.decision = this.seal.seal(
          JSON.stringify(decision),
          fieldAad(c.id, "decision"),
        );
      });
      this.watch(c.id);
      return decision;
    } catch (error) {
      await this.update(c.id, (row) => {
        // Record a definite refusal even after a cancel moved the row to cleanup;
        // otherwise reconciliation finds nothing and blocks the binding forever.
        if (row.creationStarted && !row.creationSettled) {
          if (error instanceof TavusError && !error.ambiguous) {
            row.creationSettled = true;
            row.creationFailed = true;
          } else if (row.state === "creating") row.state = "uncertain";
        }
      });
      await this.end(c.id, "preparation_failed");
      return declineFor(f, "preparation_failed");
    } finally {
      const latest = await this.update(c.id, (row) => {
        row.preparing = false;
      });
      if (latest?.state === "cleanup" || latest?.state === "uncertain")
        await this.end(c.id, latest.reason ?? "cleanup_retry");
    }
  }
  async committed(f: Receipt) {
    const c = await this.store.get<CallRecord>("calls", f.call_id);
    if (
      c &&
      c.requestId === f.request_id &&
      sameScope(c.scope, f, false) &&
      f.action === "decline"
    )
      await this.end(f.call_id, "declined");
  }
  async lifecycle(f: Lifecycle) {
    const c = await this.store.get<CallRecord>("calls", f.call_id);
    if (!c || c.requestId !== f.request_id || !sameScope(c.scope, f, false))
      return;
    if (f.transition === "ended" || f.transition === "failed")
      await this.end(c.id, f.transition);
  }
  async cancel(f: Cancel) {
    const c = await this.store.get<CallRecord>("calls", f.call_id);
    if (c) {
      if (c.requestId === f.request_id && sameScope(c.scope, f, false))
        await this.end(c.id, f.reason);
      return;
    }
    const b = (await this.store.list<Binding>("bindings")).find(
      (row) => row.scope && sameScope(row.scope, f, false),
    );
    if (!b) return;
    // Persist cancellation even before admission finishes; the later claim cannot resurrect this call.
    const tombstone: CallRecord = {
      id: f.call_id,
      bindingId: b.id,
      requestId: f.request_id,
      scope: scopeOf(f),
      createdAt: Date.now(),
      expiresAt: Date.now(),
      state: "ended",
      terminal: true,
      conversationName: "",
      roomName: "",
      reason: f.reason,
      endedAt: Date.now(),
    };
    await this.store.claimCall(tombstone);
    const latest = await this.store.get<CallRecord>("calls", f.call_id);
    if (
      latest &&
      !latest.terminal &&
      latest.requestId === f.request_id &&
      sameScope(latest.scope, f, false)
    )
      await this.end(latest.id, f.reason);
  }
  private watch(id: string) {
    if (this.watching.has(id)) return;
    this.watching.add(id);
    void this.observe(id)
      .catch(() => this.end(id, "observation_failed"))
      .catch(() => this.log.error("cleanup_failed", { call_id: id }))
      .finally(() => this.watching.delete(id));
  }
  private async observe(id: string) {
    const start = Date.now();
    let enabled = false;
    let allowanceChecked = 0;
    let polled = Date.now();
    while (!this.stopped) {
      const c = await this.store.get<CallRecord>("calls", id);
      if (!c || c.terminal || c.state === "cleanup" || c.state === "uncertain")
        return;
      const b = await this.store.get<Binding>("bindings", c.bindingId);
      if (!b || b.status !== "ready" || Date.now() >= c.expiresAt) {
        await this.end(id, "limit_or_revocation");
        return;
      }
      // One failed poll must not hang up a live call. Local revocation and the
      // expiry above still apply every second; only transient Chert errors wait.
      let readiness: CallReadiness;
      try {
        const token = await this.setup.token(b.id);
        if (Date.now() - allowanceChecked > 5000) {
          const allowance = await this.setup.control.allowance(
            token,
            b.projectId,
          );
          allowanceChecked = Date.now();
          const minutes =
            allowance?.minutes_left ?? allowance?.trial_minutes_left;
          if (
            !allowance ||
            (allowance.shared !== false &&
              (typeof minutes !== "number" || minutes <= 0))
          ) {
            await this.end(id, "allowance_exhausted");
            return;
          }
        }
        readiness = await this.setup.control.callReadiness(
          token,
          b.projectId,
          b.lineId,
          id,
        );
        polled = Date.now();
      } catch (error) {
        if (
          !transientChert(error) ||
          Date.now() - polled > (this.config.observeGraceMs ?? 10_000)
        )
          throw error;
        readiness = "waiting";
      }
      if (readiness === "terminal") {
        await this.end(id, "chert_ended");
        return;
      }
      if (!enabled && readiness === "ready") {
        const handle = this.handles.get(id);
        if (!handle) throw new Error("media_missing");
        await handle.enable();
        enabled = true;
        await this.update(id, (row) => {
          if (row.state === "accepted") {
            row.state = "active";
            row.activeAt = Date.now();
          }
        });
      }
      if (!enabled && Date.now() - start > 15000) {
        await this.end(id, "connection_timeout");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  async end(id: string, reason: string): Promise<void> {
    await this.update(id, (c) => {
      if (!c.terminal) {
        // Keep the first reason: a later end (media_ended after a stop) is an effect, not the cause.
        if (c.state !== "cleanup") c.reason = reason;
        c.state = "cleanup";
      }
    });
    const existing = this.cleanup.get(id);
    if (existing) return existing;
    const work = this.clean(id);
    this.cleanup.set(id, work);
    try {
      await work;
    } finally {
      this.cleanup.delete(id);
    }
  }
  private async clean(id: string) {
    let c = await this.store.get<CallRecord>("calls", id);
    if (!c || c.terminal) return;
    const handle = this.handles.get(id);
    this.handles.delete(id);
    try {
      await handle?.stop();
    } catch {
      this.log.warn("worker_cleanup_pending", { call_id: id });
    }
    const b = await this.store.get<Binding>("bindings", c.bindingId);
    if (b && !c.chertEnded) {
      try {
        const result = await this.setup.cleanupCall(b.id, id);
        if (result.terminal)
          await this.update(id, (r) => {
            r.chertEnded = true;
          });
      } catch {
        this.log.warn("chert_cleanup_pending", { call_id: id });
      }
    }
    if (!c.roomDeleted) {
      try {
        await this.rooms.delete(c.roomName);
        await this.update(id, (r) => {
          r.roomDeleted = true;
        });
      } catch {
        this.log.warn("room_cleanup_pending", { call_id: id });
      }
    }
    c = (await this.store.get<CallRecord>("calls", id))!;
    if (c.tavusKey && !c.conversationEnded) {
      const key = this.seal.open(c.tavusKey, fieldAad(id, "tavusKey"));
      try {
        if (!c.conversationId && c.creationStarted && !c.creationFailed) {
          const matches = await this.tavus.findConversations(
            key,
            c.conversationName,
          );
          // Empty results do not prove an ambiguous POST did not create a room. Keep blocked for reconciliation.
          if (matches.length === 0) return;
          let allEnded = true;
          for (const match of matches)
            if (match.status !== "ended") {
              await this.tavus.endConversation(key, match.id);
              if (
                (await this.tavus.conversationStatus(key, match.id)) !== "ended"
              )
                allEnded = false;
            }
          await this.update(id, (r) => {
            r.reconciledConversationIds = matches.map((m) => m.id);
            r.conversationEnded = allEnded;
            r.creationSettled = true;
          });
        } else {
          let ended = true;
          if (c.conversationId) {
            await this.tavus.endConversation(key, c.conversationId);
            ended =
              (await this.tavus.conversationStatus(key, c.conversationId)) ===
              "ended";
          }
          await this.update(id, (r) => {
            r.conversationEnded = ended;
          });
        }
      } catch {
        this.log.warn("tavus_cleanup_pending", { call_id: id });
      }
    }
    await this.update(id, (r) => {
      if (
        !r.preparing &&
        r.roomDeleted &&
        r.conversationEnded &&
        r.chertEnded
      ) {
        r.state = "ended";
        r.terminal = true;
        r.endedAt = Date.now();
        delete r.tavusKey;
        delete r.callbackSecret;
        delete r.decision;
      }
    });
  }
  async callback(
    raw: Uint8Array,
    signature: string | undefined,
  ): Promise<boolean> {
    // Retain only a digest of authenticated events, so retries acknowledge without reapplying transitions.
    const digest = createHash("sha256")
      .update(signature ?? "")
      .update(raw)
      .digest("hex");
    // This route is public: verify against open calls only, then use an indexed
    // digest lookup for retries of calls that have since ended.
    for (const c of await this.store.openCalls<CallRecord>()) {
      if (!c.callbackSecret) continue;
      const event = verifyCallback(
        raw,
        signature,
        this.seal.open(c.callbackSecret, fieldAad(c.id, "callbackSecret")),
      );
      if (
        !event ||
        (c.conversationId && event.conversationId !== c.conversationId)
      )
        continue;
      if (
        Array.isArray(c.callbackDigests) &&
        c.callbackDigests.includes(digest)
      )
        return true;
      await this.update(c.id, (r) => {
        if (!r.conversationId) r.conversationId = event.conversationId;
        r.callbackDigests = [
          ...(Array.isArray(r.callbackDigests) ? r.callbackDigests : []).slice(
            -31,
          ),
          digest,
        ];
        if (event.eventType === "system.shutdown") r.conversationEnded = true;
        if (event.eventType === "system.pal_joined") r.palJoinedAt = Date.now();
      });
      if (event.eventType === "system.shutdown")
        await this.end(c.id, "tavus_ended");
      return true;
    }
    return this.store.callbackSeen(digest);
  }
  async recover() {
    for (const c of await this.store.list<CallRecord>("calls"))
      if (!c.terminal) {
        await this.update(c.id, (row) => {
          row.preparing = false;
        });
        await this.end(c.id, "service_restart");
      }
  }
  async retryCleanup() {
    for (const c of await this.store.openCalls<CallRecord>())
      if (["cleanup", "uncertain"].includes(c.state))
        await this.end(c.id, c.reason ?? "cleanup_retry");
  }
  async disconnect(bindingId: string) {
    for (const c of await this.store.list<CallRecord>("calls"))
      if (c.bindingId === bindingId && !c.terminal)
        await this.end(c.id, "disconnected");
  }
  async stop() {
    this.stopped = true;
    // Media must stop even if database ownership was lost and journal reads fail.
    await Promise.allSettled(
      [...this.handles.values()].map((handle) => handle.stop()),
    );
    this.handles.clear();
    for (const c of await this.store.list<CallRecord>("calls"))
      if (!c.terminal) await this.end(c.id, "service_stopping");
  }
}
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("deadline_exceeded")),
          Math.max(0, ms),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
