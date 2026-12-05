import { beforeAll, afterAll, it, expect } from "vitest";
import { PostgresStore } from "../src/store.js";
import { startPostgres, type TestPostgres } from "./helpers/postgres.js";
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
