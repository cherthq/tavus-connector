/** Boots the real service against throwaway Postgres; calls and external providers stay disabled. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { serve } from "@hono/node-server";
import { startPostgres } from "../tests/helpers/postgres.js";
import { PostgresStore } from "../src/store.js";
import { createService } from "../src/service.js";
import { readConfig } from "../src/config.js";
import { silentLogger } from "../src/log.js";
const pg = await startPostgres();
if (!pg) throw new Error("Postgres_required");
let service: ReturnType<typeof createService> | undefined;
let server: ReturnType<typeof serve> | undefined;
try {
  const config = readConfig({
    PUBLIC_ORIGIN: "http://127.0.0.1:8080",
    CHERT_ORIGIN: "https://chert.example.invalid",
    CHERT_RELAY_ORIGIN: "https://relay.example.invalid",
    CHERT_TAVUS_CLIENT_SECRET: randomBytes(32).toString("hex"),
    SEAL_KEY: randomBytes(32).toString("base64"),
    DATABASE_URL: pg.url,
    LIVEKIT_URL: "wss://rooms.example.invalid",
    LIVEKIT_API_KEY: "synthetic",
    LIVEKIT_API_SECRET: randomBytes(32).toString("hex"),
    CALLS_ENABLED: "false",
  });
  const store = await PostgresStore.connect(pg.url);
  service = createService(config, store, silentLogger);
  await service.start();
  server = serve({ fetch: service.app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) =>
    server!.once("listening", () => resolve()),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listen_failed");
  const result = await promisify(execFile)(process.execPath, [
    "node_modules/tsx/dist/cli.mjs",
    "scripts/smoke.ts",
    `http://127.0.0.1:${address.port}`,
  ]);
  process.stdout.write(result.stdout);
  if (
    (await store.list("calls")).length ||
    (await store.list("bindings")).length
  )
    throw new Error("smoke_mutated_state");
  console.log(
    "Real service startup/shutdown and Postgres integration passed with calls disabled.",
  );
} finally {
  if (server)
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    );
  await service?.stop();
  await pg.stop();
}
