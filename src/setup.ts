import { randomUUID } from "node:crypto";
import {
  ChertControl,
  ChertError,
  type TavusGrant,
  type LoginStart,
} from "./chert/control.js";
import { TavusClient, type Pal } from "./tavus/client.js";
import { Sealer, fieldAad } from "./seal.js";
import { Serial, type Store } from "./store.js";
import type { Binding, Setup, CallRecord } from "./models.js";

export interface SetupHooks {
  changed(): Promise<void>;
  disconnect(bindingId: string): Promise<void>;
}
export class SetupService {
  private readonly serial = new Serial();
  private readonly grants = new Serial();
  private readonly scopes = new Serial();
  constructor(
    readonly store: Store,
    readonly control: ChertControl,
    readonly tavus: TavusClient,
    readonly seal: Sealer,
    private readonly hooks: SetupHooks,
    readonly callsEnabled: boolean,
    private readonly pilotProjects: Set<string>,
  ) {}
  private pack(id: string, field: string, value: unknown) {
    return this.seal.seal(JSON.stringify(value), fieldAad(id, field));
  }
  private unpack<T>(id: string, field: string, value: string): T {
    return JSON.parse(this.seal.open(value, fieldAad(id, field))) as T;
  }
  private async session(id: string) {
    const s = await this.store.get<Setup>("setups", id);
    if (!s || s.expiresAt < Date.now()) throw new Error("session_expired");
    return s;
  }
  async bindingForSession(id: string) {
    const s = await this.session(id);
    const b = s.bindingId
      ? await this.store.get<Binding>("bindings", s.bindingId)
      : undefined;
    if (!b) throw new Error("signin_required");
    return b;
  }
  async token(id: string): Promise<string> {
    return this.grants.run(id, async () => {
      const b = await this.store.get<Binding>("bindings", id);
      if (!b || !b.grant) throw new Error("grant_missing");
      let grant = this.unpack<TavusGrant>(id, "grant", b.grant);
      if (grant.expiresAt < Date.now() + 30000) {
        const fresh = await this.control.refreshGrant(grant.refresh);
        if (
          fresh.projectId !== b.projectId ||
          fresh.lineId !== b.lineId ||
          this.seal.digest(fresh.phone, "owner") !== b.ownerDigest
        )
          throw new Error("grant_scope_changed");
        grant = fresh;
        await this.store.mutate<Binding>("bindings", id, (current) => {
          if (current.status === "disconnected")
            throw new Error("grant_revoked");
          current.grant = this.pack(id, "grant", grant);
          return current;
        });
      }
      return grant.access;
    });
  }
  async cleanupCall(bindingId: string, callId: string) {
    const b = await this.store.get<Binding>("bindings", bindingId);
    if (!b?.grant) throw new Error("cleanup_grant_missing");
    const g = this.unpack<TavusGrant>(b.id, "grant", b.grant);
    return this.control.cleanupCall(g.refresh, b.projectId, b.lineId, callId);
  }
  async startLogin(id: string) {
    await this.serial.run(id, async () => {
      const current = await this.store.get<Setup>("setups", id);
      if (
        current?.login &&
        current.expiresAt > Date.now() &&
        current.loginStartedAt! > Date.now() - 10000
      )
        return;
      const login = await this.control.startLogin();
      const s: Setup = {
        id,
        createdAt: Date.now(),
        expiresAt: Date.now() + 86400000,
        login: this.pack(id, "login", login),
        loginStartedAt: Date.now(),
      };
      await this.store.put("setups", s);
    });
  }
  async pollLogin(id: string) {
    await this.serial.run(id, async () => {
      const s = await this.session(id);
      if (!s.login) return;
      const login = this.unpack<LoginStart>(id, "login", s.login);
      if ((s.loginStartedAt ?? 0) + login.expiresIn * 1000 < Date.now())
        throw new Error("login_expired");
      if (s.lastPollAt && Date.now() - s.lastPollAt < login.interval * 1000)
        return;
      s.lastPollAt = Date.now();
      await this.store.put("setups", s);
      const result = await this.control.pollLogin(login.deviceCode);
      if (result.status === "pending") return;
      if (result.status === "expired") throw new Error("login_expired");
      const g = result.grant;
      if (!this.pilotProjects.has(g.projectId)) {
        await this.control.revokeGrant(g.refresh);
        throw new Error("pilot_invite_required");
      }
      await this.scopes
        .run(`${g.projectId}:${g.lineId}`, async () => {
          const bindings = await this.store.list<Binding>("bindings");
          let binding = bindings.find(
            (b) =>
              b.projectId === g.projectId &&
              b.lineId === g.lineId &&
              b.status !== "disconnected",
          );
          if (
            binding &&
            binding.ownerDigest !== this.seal.digest(g.phone, "owner")
          )
            throw new Error("line_occupied");
          if (binding?.status === "disconnecting")
            throw new Error("cleanup_pending");
          const lines = await this.control.lines(g.access, g.projectId);
          const line = lines.find((l) => l.id === g.lineId);
          if (!line?.phone_number) throw new Error("line_unavailable");
          if (binding?.scope && binding.connection)
            await this.control.adoptGrant(
              g.access,
              binding.scope.binding_id,
              this.seal.open(
                binding.connection,
                fieldAad(binding.id, "connection"),
              ),
            );
          if (!binding) {
            const bid = randomUUID();
            binding = {
              id: bid,
              projectId: g.projectId,
              projectName: result.projectName ?? "Chert project",
              lineId: g.lineId,
              grant: "",
              phone: this.seal.seal(g.phone, fieldAad(bid, "phone")),
              line: this.seal.seal(line.phone_number, fieldAad(bid, "line")),
              ownerDigest: this.seal.digest(g.phone, "owner"),
              memoryEnabled: false,
              status: "setup",
              updatedAt: Date.now(),
            };
          }
          const existing = await this.store.get<Binding>(
            "bindings",
            binding.id,
          );
          if (existing) {
            const bid = binding.id;
            binding = await this.store.mutate<Binding>(
              "bindings",
              bid,
              (current) => {
                if (
                  current.status === "disconnecting" ||
                  current.status === "disconnected"
                )
                  throw new Error("cleanup_pending");
                return {
                  ...current,
                  grant: this.pack(bid, "grant", g),
                  updatedAt: Date.now(),
                };
              },
            );
          } else {
            binding.grant = this.pack(binding.id, "grant", g);
            await this.store.put("bindings", binding);
          }
          s.bindingId = binding.id;
          delete s.login;
          await this.store.put("setups", s);
        })
        .catch(async (error) => {
          try {
            await this.control.revokeGrant(g.refresh);
          } catch {}
          throw error;
        });
    });
  }
  async setKey(id: string, key: string) {
    await this.serial.run(id, async () => {
      if (!key.trim() || key.length > 4096) throw new Error("invalid_key");
      const chosen = await this.bindingForSession(id);
      await this.scopes.run(
        `${chosen.projectId}:${chosen.lineId}`,
        async () => {
          const b = await this.bindingForSession(id);
          await this.assertIdle(b);
          const pals = await this.tavus.listPals(key.trim());
          const fresh = await this.bindingForSession(id);
          await this.assertIdle(fresh);
          await this.store.saveSetupKey(
            id,
            b.id,
            this.seal.seal(key.trim(), fieldAad(id, "pendingKey")),
          );
          // A single eligible PAL can be preselected by the page; activation still requires a POST.
          void pals;
        },
      );
    });
  }
  async refreshPals(id: string) {
    const b = await this.bindingForSession(id);
    await this.tavus.listPals(await this.keyForSession(id, b));
    const s = await this.session(id);
    s.choosingPal = true;
    await this.store.put("setups", s);
  }
  private async keyForSession(id: string, b: Binding) {
    const s = await this.session(id);
    if (s.pendingKey)
      return this.seal.open(s.pendingKey, fieldAad(id, "pendingKey"));
    if (b.tavusKey)
      return this.seal.open(b.tavusKey, fieldAad(b.id, "tavusKey"));
    throw new Error("key_required");
  }
  private async assertIdle(b: Binding) {
    if (b.status === "disconnecting" || b.status === "disconnected")
      throw new Error("connection_disabled");
    if (
      (await this.store.list<CallRecord>("calls")).some(
        (c) => c.bindingId === b.id && !c.terminal,
      )
    )
      throw new Error("call_in_progress");
  }
  async selectPal(id: string, palId: string, memoryEnabled: boolean) {
    await this.serial.run(id, async () => {
      const selected = await this.bindingForSession(id);
      await this.scopes.run(
        `${selected.projectId}:${selected.lineId}`,
        async () => {
          const b = await this.bindingForSession(id);
          await this.assertIdle(b);
          const key = await this.keyForSession(id, b);
          const pal = (await this.tavus.listPals(key)).find(
            (p) => p.id === palId,
          );
          if (!pal?.faceId) throw new Error("face_required");
          const token = await this.token(b.id);
          const lines = await this.control.lines(token, b.projectId);
          const line = lines.find((l) => l.id === b.lineId);
          if (!line || line.current_call_id) throw new Error("line_busy");
          const allowance = await this.control.allowance(token, b.projectId);
          const minutesLeft =
            allowance?.minutes_left ??
            allowance?.trial_minutes_left ??
            undefined;
          const connectors = await this.control.connectors(token, b.projectId);
          const occupied = connectors.find(
            (c) =>
              c.scope.line_id === b.lineId &&
              ["active", "draining"].includes(c.state) &&
              c.scope.binding_id !== b.scope?.binding_id,
          );
          if (occupied) throw new Error("line_occupied");
          if (!b.scope) {
            const enrolled = await this.control.enroll(
              token,
              b.projectId,
              b.lineId,
              "tavus-connector",
            );
            b.scope = enrolled.scope;
            b.connection = this.seal.seal(
              enrolled.credentials.connection,
              fieldAad(b.id, "connection"),
            );
            b.recovery = this.seal.seal(
              enrolled.credentials.recovery,
              fieldAad(b.id, "recovery"),
            );
            // Persist credentials before activation so an interrupted setup can resume safely.
            await this.store.mutate<Binding>("bindings", b.id, (current) => {
              if (
                current.status === "disconnecting" ||
                current.status === "disconnected"
              )
                throw new Error("connection_disabled");
              return {
                ...current,
                scope: b.scope,
                connection: b.connection,
                recovery: b.recovery,
              };
            });
          }
          const own = connectors.find(
            (c) => c.scope.binding_id === b.scope!.binding_id,
          );
          if (own?.state !== "active")
            await this.control.activate(
              token,
              b.projectId,
              b.scope.binding_id,
              null,
              line.assignment_generation,
            );
          // Reload after refresh so a rotated grant is not overwritten by the earlier snapshot.
          await this.store.mutate<Binding>("bindings", b.id, (fresh) => {
            if (
              fresh.status === "disconnecting" ||
              fresh.status === "disconnected"
            )
              throw new Error("connection_disabled");
            Object.assign(fresh, {
              minutesLeft,
              palId: pal.id,
              palName: pal.name,
              faceId: pal.faceId,
              memoryEnabled,
              tavusKey: this.seal.seal(key, fieldAad(b.id, "tavusKey")),
              status: "ready",
              reason: undefined,
              updatedAt: Date.now(),
            });
            return fresh;
          });
          const s = await this.session(id);
          delete s.pendingKey;
          delete s.choosingPal;
          await this.store.put("setups", s);
          await this.hooks.changed();
        },
      );
    });
  }
  async disconnect(id: string) {
    const b = await this.bindingForSession(id);
    await this.store.mutate<Binding>("bindings", b.id, (current) =>
      current.status === "disconnected"
        ? current
        : { ...current, status: "disconnecting" },
    );
    for (const s of await this.store.list<Setup>("setups"))
      if (s.bindingId === b.id) {
        delete s.pendingKey;
        delete s.choosingPal;
        await this.store.put("setups", s);
      }
    await this.hooks.disconnect(b.id);
  }
  async finishDisconnect(id: string) {
    const b = await this.store.get<Binding>("bindings", id);
    if (!b || b.status !== "disconnecting") return;
    if (
      (await this.store.list<CallRecord>("calls")).some(
        (c) => c.bindingId === id && !c.terminal,
      )
    )
      return;
    const g = this.unpack<TavusGrant>(id, "grant", b.grant);
    // Revoking the grant is authoritative and idempotent; no key survives successful disconnect.
    await this.control.revokeGrant(g.refresh);
    b.status = "disconnected";
    b.grant = "";
    b.phone = "";
    b.line = "";
    delete b.tavusKey;
    delete b.connection;
    delete b.recovery;
    delete b.scope;
    await this.store.put("bindings", b);
  }
  async status(id?: string) {
    if (!id) return { step: "start" as const };
    const s = await this.store.get<Setup>("setups", id);
    if (!s || s.expiresAt < Date.now()) return { step: "start" as const };
    if (s.login) {
      const l = this.unpack<LoginStart>(id, "login", s.login);
      return {
        step: "signin" as const,
        login: {
          url: l.verificationUrlComplete,
          code: l.userCode,
          expiresAt: (s.loginStartedAt ?? 0) + l.expiresIn * 1000,
        },
      };
    }
    if (!s.bindingId) return { step: "start" as const };
    const b = await this.store.get<Binding>("bindings", s.bindingId);
    if (!b) return { step: "start" as const };
    if (b.status === "disconnected") return { step: "disconnected" as const };
    const calls = (await this.store.list<CallRecord>("calls")).filter(
      (call) => call.bindingId === b.id,
    );
    const unresolved = calls.some((call) => !call.terminal);
    const last = calls.sort((a, b) => b.createdAt - a.createdAt)[0];
    const failure =
      last?.reason &&
      ![
        "ended",
        "chert_ended",
        "tavus_ended",
        "caller_cancelled",
        "disconnected",
      ].includes(last.reason)
        ? last.reason === "allowance_exhausted"
          ? "allowance_exhausted"
          : "call_failed"
        : undefined;
    const common = {
      projectName: b.projectName,
      line: this.seal.open(b.line, fieldAad(b.id, "line")),
      minutesLeft: b.minutesLeft,
      memoryEnabled: b.memoryEnabled,
      callsEnabled: this.callsEnabled && b.status === "ready" && !unresolved,
      notice:
        b.status === "disconnecting"
          ? "Disconnecting. New calls are blocked while active sessions finish."
          : unresolved
            ? "cleanup_pending"
            : (b.reason ?? failure),
    };
    const pal = b.palId
      ? { id: b.palId, name: b.palName ?? "Your PAL", faceId: b.faceId ?? null }
      : undefined;
    if (b.status === "disconnecting")
      return { step: "disconnecting" as const, ...common, pal };
    if (s.pendingKey || s.choosingPal || (b.tavusKey && b.status !== "ready")) {
      const pals = await this.tavus.listPals(await this.keyForSession(id, b));
      return { step: "pals" as const, ...common, pals, pal };
    }
    if (b.status === "ready") return { step: "ready" as const, ...common, pal };
    return { step: "key" as const, ...common };
  }
}
