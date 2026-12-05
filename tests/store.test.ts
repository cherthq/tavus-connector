import { describe, it, expect } from "vitest";
import { MemoryStore } from "../src/store.js";
import { Sealer } from "../src/seal.js";
import { redact } from "../src/log.js";
describe("durable contract", () => {
  it("deduplicates ids and prevents overlapping calls per binding", async () => {
    const s = new MemoryStore();
    await s.put("bindings", { id: "a", status: "ready" });
    const one = { id: "1", bindingId: "a", terminal: false };
    expect(
      await Promise.all([s.claimCall(one), s.claimCall({ ...one, id: "2" })]),
    ).toEqual([true, false]);
    await s.put("calls", { ...one, terminal: true });
    expect(await s.claimCall({ ...one, id: "2" })).toBe(true);
    expect(await s.claimCall(one)).toBe(false);
  });
  it("claims a live call only for a ready binding, but always records a tombstone", async () => {
    const s = new MemoryStore();
    await s.put("bindings", { id: "a", status: "disconnecting" });
    expect(
      await s.claimCall({ id: "1", bindingId: "a", terminal: false }),
    ).toBe(false);
    expect(
      await s.claimCall({ id: "1", bindingId: "missing", terminal: false }),
    ).toBe(false);
    expect(await s.claimCall({ id: "1", bindingId: "a", terminal: true })).toBe(
      true,
    );
  });
  it("does not leak mutations through reads", async () => {
    const s = new MemoryStore();
    await s.put("bindings", { id: "a", status: "ready" });
    const row = await s.get("bindings", "a");
    row!.status = "changed";
    expect((await s.get("bindings", "a"))?.status).toBe("ready");
  });
  it("binds encrypted values to their owner and field", () => {
    const s = new Sealer(new Map([[1, Buffer.alloc(32, 1)]]));
    const encrypted = s.seal("test-credential", "one:key");
    expect(s.open(encrypted, "one:key")).toBe("test-credential");
    expect(() => s.open(encrypted, "two:key")).toThrow();
  });
  it("rejects arbitrary payloads and phone values in logs", () => {
    expect(
      redact({
        body: { key: "secret" },
        phone: "+15555550100",
        reason: "+15555550100",
        url: "https://example.invalid/?token=secret",
        error: new Error("secret"),
      }),
    ).toEqual({});
  });
});
