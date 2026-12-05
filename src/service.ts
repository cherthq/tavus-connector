import type { Config } from "./config.js";
import type { Store } from "./store.js";
import { Serial } from "./store.js";
import { Sealer, fieldAad } from "./seal.js";
import { ChertControl } from "./chert/control.js";
import { RelayConnection, type RelayState } from "./chert/relay.js";
import { TavusClient } from "./tavus/client.js";
import { ProcessMedia } from "./media/process.js";
import { LiveKitRooms } from "./media/rooms.js";
import { SetupService } from "./setup.js";
import { Calls } from "./calls.js";
import { createApp } from "./web/app.js";
import type { Logger } from "./log.js";
import type { Binding, Setup } from "./models.js";

/**
 * Whether a relay state ends the binding's calls. Losing the line ends them. A reconnect does not:
 * the per-call poll still sees Chert's terminal state and the call expiry, so a socket blip
 * must not hang up a live paid call.
 */
export function relayStateEndsCalls(state: RelayState): boolean {
  return state !== "active" && state !== "connecting";
}

export function createService(config: Config, store: Store, log: Logger) {
  const seal = new Sealer(
    new Map([[1, Buffer.from(config.SEAL_KEY, "base64")]]),
  );
  const control = new ChertControl(
    config.CHERT_ORIGIN,
    undefined,
    config.CHERT_TAVUS_CLIENT_SECRET,
  );
  const tavus = new TavusClient();
  const lk = {
    livekitUrl: config.LIVEKIT_URL,
    livekitApiKey: config.LIVEKIT_API_KEY,
    livekitApiSecret: config.LIVEKIT_API_SECRET,
  };
  const rooms = new LiveKitRooms(lk);
  const media = new ProcessMedia({
    ...lk,
    python: config.MEDIA_PYTHON,
    script: config.MEDIA_SCRIPT,
  });
  const holders = new Map<string, RelayConnection>();
  const serial = new Serial();
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const setup = new SetupService(
    store,
    control,
    tavus,
    seal,
    {
      changed: () => sync(),
      disconnect: async (id) => {
        holders.get(id)?.stop();
        holders.delete(id);
        await calls.disconnect(id);
        await setup.finishDisconnect(id);
      },
    },
    config.CALLS_ENABLED === "true",
    new Set(
      config.PILOT_PROJECT_IDS.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
  const calls = new Calls(
    store,
    setup,
    tavus,
    seal,
    rooms,
    media,
    {
      enabled: config.CALLS_ENABLED === "true",
      maxSeconds: config.MAX_CALL_SECONDS,
      publicOrigin: config.PUBLIC_ORIGIN,
    },
    log,
  );
  const app = createApp(
    {
      status: (id) => setup.status(id),
      startLogin: (id) => setup.startLogin(id),
      pollLogin: (id) => setup.pollLogin(id),
      setKey: (id, key) => setup.setKey(id, key),
      refreshPals: (id) => setup.refreshPals(id),
      selectPal: (id, pal, memory) => setup.selectPal(id, pal, memory),
      disconnect: (id) => setup.disconnect(id),
      callback: (raw, signature) => calls.callback(raw, signature),
    },
    {
      publicOrigin: config.PUBLIC_ORIGIN,
      sessionSecret: seal.signingKey().toString("base64url"),
    },
  );
  app.get("/ready", (c) => c.json({ ready: running }, running ? 200 : 503));
  async function sync() {
    await serial.run("sync", async () => {
      const bindings = await store.list<Binding>("bindings");
      for (const [id, holder] of holders) {
        if (
          !running ||
          !bindings.some((b) => b.id === id && b.status === "ready")
        ) {
          holder.stop();
          holders.delete(id);
        }
      }
      if (!running || config.CALLS_ENABLED !== "true") return;
      for (const b of bindings) {
        if (
          b.status !== "ready" ||
          !b.scope ||
          !b.connection ||
          holders.has(b.id)
        )
          continue;
        const holder = new RelayConnection({
          origin: config.CHERT_RELAY_ORIGIN,
          credential: seal.open(b.connection, fieldAad(b.id, "connection")),
          scope: b.scope,
          handler: calls.handler(b.id),
          log,
          bindingId: b.id,
        });
        holder.on("line_taken", () => {
          void (async () => {
            await store.mutate<Binding>("bindings", b.id, (current) =>
              current.status === "ready"
                ? { ...current, status: "paused", reason: "line_unavailable" }
                : current,
            );
            await calls.disconnect(b.id);
          })().catch(() =>
            log.error("binding_pause_failed", { binding_id: b.id }),
          );
        });
        holder.on("state", (state: RelayState) => {
          if (relayStateEndsCalls(state))
            void calls
              .disconnect(b.id)
              .catch(() =>
                log.error("call_cleanup_failed", { binding_id: b.id }),
              );
        });
        holders.set(b.id, holder);
        holder.start();
      }
    });
  }
  async function tick() {
    if (!running) return;
    try {
      await calls.retryCleanup();
      for (const b of await store.list<Binding>("bindings"))
        if (b.status === "disconnecting") await setup.finishDisconnect(b.id);
      // Setup credentials have bounded retention even when onboarding is abandoned.
      for (const s of await store.list<Setup>("setups"))
        if (s.expiresAt < Date.now()) await store.delete("setups", s.id);
      await sync();
    } catch {
      log.error("maintenance_failed");
    }
    if (running) {
      timer = setTimeout(() => void tick(), 5000);
      timer.unref();
    }
  }
  const service = {
    app,
    setup,
    calls,
    async start() {
      await calls.recover();
      running = true;
      await sync();
      void tick();
    },
    async stop() {
      running = false;
      clearTimeout(timer);
      for (const h of holders.values()) h.stop();
      holders.clear();
      try {
        await calls.stop();
      } finally {
        await store.close();
      }
    },
  };
  store.onLoss?.(() => {
    void service.stop().catch(() => log.error("database_lease_lost"));
  });
  return service;
}
