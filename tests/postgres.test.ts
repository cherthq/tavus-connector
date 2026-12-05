import { Pool } from "pg";
import { beforeAll, afterAll, it, expect } from "vitest";
import { PostgresStore } from "../src/store.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  freePort,
  startPostgres,
  type TestPostgres,
} from "./helpers/postgres.js";
let pg: TestPostgres;
let store: PostgresStore;
beforeAll(async () => {
  const result = await startPostgres();
  if (!result)
    throw new Error("Postgres 16 required; set TAVUS_TEST_POSTGRES_BIN");
  pg = result;
  store = await PostgresStore.connect(pg.url);
}, 20000);
afterAll(async () => {
  await store?.close();
  await pg?.stop();
});
it("persists calls across restart and prevents a second process holder", async () => {
  await store.put("bindings", { id: "binding", status: "ready" });
  const c = {
    id: "persisted",
    bindingId: "binding",
    terminal: false,
    state: "uncertain",
  };
  expect(await store.claimCall(c)).toBe(true);
  await expect(PostgresStore.connect(pg.url)).rejects.toThrow(
    "connector_already_running",
  );
  await store.close();
  store = await PostgresStore.connect(pg.url);
  expect((await store.get("calls", c.id))?.state).toBe("uncertain");
  expect(await store.claimCall({ ...c, id: "replacement" })).toBe(false);
  await store.put("calls", { ...c, terminal: true });
  expect(await store.claimCall({ ...c, id: "replacement" })).toBe(true);
  expect(await store.claimCall(c)).toBe(false);
});

it("atomically refuses pending credentials once disconnect has started", async () => {
  await store.put("bindings", {
    id: "credentials-owner",
    projectId: "project",
    lineId: "line",
    status: "ready",
  });
  await store.put("setups", {
    id: "credentials-session",
    bindingId: "credentials-owner",
  });
  await store.saveSetupKey(
    "credentials-session",
    "credentials-owner",
    "sealed-one",
  );
  await store.mutate("bindings", "credentials-owner", (row) => ({
    ...row,
    status: "disconnecting",
  }));
  await expect(
    store.saveSetupKey(
      "credentials-session",
      "credentials-owner",
      "sealed-two",
    ),
  ).rejects.toThrow("connection_disabled");
  expect((await store.get("setups", "credentials-session"))?.pendingKey).toBe(
    "sealed-one",
  );
});

it("refuses a live call claim once disconnect has started, but records a tombstone", async () => {
  await store.put("bindings", { id: "leaving", status: "ready" });
  await store.mutate("bindings", "leaving", (row) => ({
    ...row,
    status: "disconnecting",
  }));
  const c = { id: "late-offer", bindingId: "leaving", terminal: false };
  expect(await store.claimCall(c)).toBe(false);
  expect(await store.get("calls", c.id)).toBeUndefined();
  expect(await store.claimCall({ ...c, terminal: true })).toBe(true);
});

it("lists only open calls and finds an accepted callback digest by index", async () => {
  await store.put("calls", {
    id: "open-call",
    bindingId: "open-owner",
    terminal: false,
    callbackDigests: ["digest-open"],
  });
  await store.put("calls", {
    id: "ended-call",
    bindingId: "ended-owner",
    terminal: true,
    callbackDigests: ["digest-ended"],
  });
  const open = (await store.openCalls()).map((c) => c.id);
  expect(open).toContain("open-call");
  expect(open).not.toContain("ended-call");
  expect(await store.callbackSeen("digest-ended")).toBe(true);
  expect(await store.callbackSeen("digest-open")).toBe(true);
  expect(await store.callbackSeen("digest-unknown")).toBe(false);
  await store.put("calls", {
    id: "open-call",
    bindingId: "open-owner",
    terminal: true,
  });
});

it("fences the service when its database ownership connection is lost", async () => {
  const admin = new Pool({ connectionString: pg.url, max: 1 });
  const lost = new Promise<void>((resolve) => store.onLoss(resolve));
  try {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype='advisory' AND classid=183746 AND objid=22941",
    );
    await lost;
    await expect(store.list("calls")).rejects.toThrow("store_unavailable");
  } finally {
    await admin.end();
  }
  await store.close();
  store = await PostgresStore.connect(pg.url);
});

it("exits the process non-zero when the running service loses its lease", async () => {
  await store.close();
  const child = spawn(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "src/main.ts"],
    {
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH,
        PORT: String(await freePort()),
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
      },
    },
  );
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  const admin = new Pool({ connectionString: pg.url, max: 1 });
  try {
    await new Promise<void>((resolve, reject) => {
      let out = "";
      child.stdout!.on("data", (chunk) => {
        out += chunk;
        if (out.includes("service_started")) resolve();
      });
      void exited.then(() => reject(new Error("service_did_not_start")));
    });
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype='advisory' AND classid=183746 AND objid=22941",
    );
    const code = await Promise.race([
      exited,
      new Promise<"running">((resolve) =>
        setTimeout(() => resolve("running"), 8000).unref(),
      ),
    ]);
    expect(code).toBe(1);
  } finally {
    child.kill("SIGKILL");
    await admin.end();
  }
  store = await PostgresStore.connect(pg.url);
}, 30000);
