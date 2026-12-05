import { serve } from "@hono/node-server";
import { readConfig } from "./config.js";
import { PostgresStore } from "./store.js";
import { createLogger } from "./log.js";
import { createService } from "./service.js";
const log = createLogger();
async function main() {
  const config = readConfig();
  const store = await PostgresStore.connect(config.DATABASE_URL);
  const service = createService(config, store, log);
  await service.start();
  const server = serve({
    fetch: service.app.fetch,
    port: config.PORT,
    hostname: "0.0.0.0",
  });
  log.info("service_started");
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await service.stop();
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.once(
      signal,
      () =>
        void stop().catch(() => {
          log.error("shutdown_failed");
          process.exitCode = 1;
        }),
    );
  process.on("unhandledRejection", () => {
    log.error("unhandled_rejection");
    void stop().finally(() => {
      process.exitCode = 1;
    });
  });
}
main().catch(() => {
  log.error("startup_failed");
  process.exitCode = 1;
});
