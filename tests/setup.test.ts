import { describe, expect, it, vi } from "vitest";
import { SetupService } from "../src/setup.js";
import { MemoryStore } from "../src/store.js";
import { Sealer, fieldAad } from "../src/seal.js";
import {
  ChertControl,
  type Connector,
  type Line,
  type LoginPoll,
  type TavusGrant,
} from "../src/chert/control.js";
import { TavusClient, TavusError, type Pal } from "../src/tavus/client.js";
import type { Binding, Setup } from "../src/models.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function fixture() {
  const store = new MemoryStore();
  const seal = new Sealer(new Map([[1, Buffer.alloc(32, 9)]]));
  let loginCount = 0;
  const grant = (label = "1"): TavusGrant => ({
    access: `access-${label}`,
    refresh: `refresh-${label}`,
    expiresAt: Date.now() + 3600_000,
    projectId: "project",
    lineId: "line",
    phone: "+15555550101",
  });
  const scope = {
    project_id: "project",
    line_id: "line",
    binding_id: "connector-binding",
    binding_epoch: 1,
    instance_id: "instance",
    connection_generation: 1,
    session_mode: "byor" as const,
  };
  const line: Line = {
    id: "line",
    phone_number: "+15555550999",
    supports_audio: true,
    supports_video: true,
    video_eligible: true,
    status: "active",
    current_call_id: null,
    assignment_generation: 3,
  };
  const connectorRows: Connector[] = [];
  const control = {
    startLogin: vi.fn(async () => ({
      deviceCode: `device-${++loginCount}`,
      userCode: "ABCD",
      verificationUrl: "https://chert.test/verify",
      verificationUrlComplete: "https://chert.test/verify?code=ABCD",
      expiresIn: 600,
      interval: 1,
    })),
    pollLogin: vi.fn(async (device: string): Promise<LoginPoll> => ({
      status: "approved",
      accessToken: grant(device).access,
      projectId: "project",
      projectName: "Pilot project",
      expiresIn: 3600,
      grant: grant(device),
    })),
    lines: vi.fn(async (_access: string, _project: string) => [
      structuredClone(line),
    ]),
    allowance: vi.fn(async () => ({ shared: true, minutes_left: 12 })),
    connectors: vi.fn(async () => structuredClone(connectorRows)),
    enroll: vi.fn(async () => {
      connectorRows.push({
        scope,
        name: "Tavus PAL",
        state: "standby",
        connected: false,
      });
      return {
        scope,
        credentials: {
          connection: "private-connection",
          recovery: "private-recovery",
        },
      };
    }),
    activate: vi.fn(async () => {
      connectorRows[0]!.state = "active";
    }),
    adoptGrant: vi.fn(
      async (
        _access: string,
        _binding: string,
        _connection: string,
      ): Promise<void> => undefined,
    ),
    refreshGrant: vi.fn(async (_refresh: string) => grant("rotated")),
    revokeGrant: vi.fn(async (_refresh: string) => undefined),
  };
  const pals: Pal[] = [
    { id: "pal-1", name: "Alex", faceId: "face-1" },
    { id: "pal-2", name: "Sam", faceId: "face-2" },
  ];
  const tavus = {
    listPals: vi.fn(async (_key: string) => structuredClone(pals)),
    createConversation: vi.fn(),
  };
  const hooks = {
    changed: vi.fn(async () => undefined),
    disconnect: vi.fn(async (_binding: string) => undefined),
  };
  const setup = new SetupService(
    store,
    control as unknown as ChertControl,
    tavus as unknown as TavusClient,
    seal,
    hooks,
    true,
    new Set(["project"]),
  );
  const login = async (id = "session-1") => {
    await setup.startLogin(id);
    await setup.pollLogin(id);
    return setup.bindingForSession(id);
  };
  const ready = async (id = "session-1") => {
    const b = await login(id);
    await setup.setKey(id, "test-tavus-key");
    await setup.selectPal(id, "pal-1", true);
    return (await store.get<Binding>("bindings", b.id))!;
  };
  const savedGrant = (b: Binding) =>
    JSON.parse(seal.open(b.grant, fieldAad(b.id, "grant"))) as TavusGrant;
  return {
    store,
    seal,
    scope,
    line,
    connectorRows,
    control,
    tavus,
    hooks,
    setup,
    login,
    ready,
    grant,
    savedGrant,
  };
}

describe("creator setup flow", () => {
  it("completes sign-in, key verification, PAL selection, enrollment and return without starting a conversation", async () => {
    const h = fixture();
    expect((await h.setup.status()).step).toBe("start");
    await h.setup.startLogin("session-1");
    expect((await h.setup.status("session-1")).step).toBe("signin");
    await h.setup.pollLogin("session-1");
    expect((await h.setup.status("session-1")).step).toBe("key");
    await h.setup.setKey("session-1", "  test-tavus-key  ");
    const picking = await h.setup.status("session-1");
    expect(picking.step).toBe("pals");
    if (picking.step === "pals") expect(picking.pals).toHaveLength(2);
    await h.setup.selectPal("session-1", "pal-1", true);
    const status = await h.setup.status("session-1");
    expect(status.step).toBe("ready");
    if (status.step === "ready") {
      expect(status.pal?.name).toBe("Alex");
      expect(status.projectName).toBe("Pilot project");
      expect(status.line).toBe("+15555550999");
      expect(status.minutesLeft).toBe(12);
    }
    const original = await h.setup.bindingForSession("session-1");
    expect(
      h.seal.open(original.tavusKey!, fieldAad(original.id, "tavusKey")),
    ).toBe("test-tavus-key");
    expect(JSON.stringify(await h.store.list("bindings"))).not.toContain(
      "test-tavus-key",
    );
    expect(
      (await h.store.get<Setup>("setups", "session-1"))?.pendingKey,
    ).toBeUndefined();
    const returning = await h.login("session-2");
    expect(returning.id).toBe(original.id);
    expect(returning.palId).toBe("pal-1");
    expect(h.control.adoptGrant).toHaveBeenCalledWith(
      "access-device-2",
      h.scope.binding_id,
      "private-connection",
    );
    expect(h.control.enroll).toHaveBeenCalledTimes(1);
    expect(h.control.activate).toHaveBeenCalledTimes(1);
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
  });

  it("uses one binding and enrollment for concurrent sessions selecting the same project and line", async () => {
    const h = fixture();
    const [one, two] = await Promise.all([h.login("one"), h.login("two")]);
    expect(one.id).toBe(two.id);
    expect(await h.store.list("bindings")).toHaveLength(1);
    await Promise.all([
      h.setup.setKey("one", "key-one"),
      h.setup.setKey("two", "key-two"),
    ]);
    await Promise.all([
      h.setup.selectPal("one", "pal-1", true),
      h.setup.selectPal("two", "pal-2", false),
    ]);
    expect(h.control.enroll).toHaveBeenCalledTimes(1);
    expect(h.control.activate).toHaveBeenCalledTimes(1);
    expect((await h.setup.bindingForSession("one")).palId).toBe("pal-2");
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
  });

  it("keeps an empty PAL list recoverable and refuses a PAL without a face", async () => {
    const h = fixture();
    await h.login();
    h.tavus.listPals.mockResolvedValue([]);
    await h.setup.setKey("session-1", "test-key");
    const empty = await h.setup.status("session-1");
    expect(empty.step).toBe("pals");
    if (empty.step === "pals") expect(empty.pals).toEqual([]);
    h.tavus.listPals.mockResolvedValue([
      { id: "pal-1", name: "Alex", faceId: null },
    ]);
    await h.setup.refreshPals("session-1");
    await expect(
      h.setup.selectPal("session-1", "pal-1", false),
    ).rejects.toThrow("face_required");
    expect(h.control.enroll).not.toHaveBeenCalled();
    expect(h.control.activate).not.toHaveBeenCalled();
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
  });

  it("rejects an invalid key without persisting it or replacing the ready connection", async () => {
    const h = fixture();
    const binding = await h.ready();
    h.tavus.listPals.mockRejectedValue(new TavusError("unauthorized"));
    await expect(h.setup.setKey("session-1", "invalid-key")).rejects.toThrow(
      "tavus_unauthorized",
    );
    expect(
      (await h.store.get<Setup>("setups", "session-1"))?.pendingKey,
    ).toBeUndefined();
    expect((await h.setup.bindingForSession("session-1")).tavusKey).toBe(
      binding.tavusKey,
    );
  });

  it("preserves the rotated Chert grant when PAL activation persists its update", async () => {
    const h = fixture();
    const binding = await h.login();
    const expired = { ...h.savedGrant(binding), expiresAt: Date.now() - 1 };
    binding.grant = h.seal.seal(
      JSON.stringify(expired),
      fieldAad(binding.id, "grant"),
    );
    await h.store.put("bindings", binding);
    await h.setup.setKey("session-1", "test-key");
    await h.setup.selectPal("session-1", "pal-1", true);
    expect(h.control.refreshGrant).toHaveBeenCalledTimes(1);
    expect(
      h.savedGrant(await h.setup.bindingForSession("session-1")).refresh,
    ).toBe("refresh-rotated");
  });

  it("changes the PAL without signup and commits a new Tavus key only on selection", async () => {
    const h = fixture();
    const original = await h.ready();
    await h.setup.setKey("session-1", "replacement-key");
    expect((await h.setup.bindingForSession("session-1")).tavusKey).toBe(
      original.tavusKey,
    );
    await h.setup.selectPal("session-1", "pal-2", false);
    const updated = await h.setup.bindingForSession("session-1");
    expect(updated.palId).toBe("pal-2");
    expect(updated.memoryEnabled).toBe(false);
    expect(
      h.seal.open(updated.tavusKey!, fieldAad(updated.id, "tavusKey")),
    ).toBe("replacement-key");
    expect(h.control.startLogin).toHaveBeenCalledTimes(1);
    expect(h.control.enroll).toHaveBeenCalledTimes(1);
  });

  it("preserves an occupied connector line without enrolling or taking it over", async () => {
    const h = fixture();
    await h.login();
    h.connectorRows.push({
      scope: { ...h.scope, binding_id: "existing-nomi" },
      state: "active",
      name: "Existing connector",
      connected: true,
    });
    await h.setup.setKey("session-1", "test-key");
    await expect(
      h.setup.selectPal("session-1", "pal-1", false),
    ).rejects.toThrow("line_occupied");
    expect(h.control.enroll).not.toHaveBeenCalled();
    expect(h.control.activate).not.toHaveBeenCalled();
    expect(h.connectorRows[0]!.scope.binding_id).toBe("existing-nomi");
  });

  it("resumes after activation fails using the already persisted enrollment", async () => {
    const h = fixture();
    await h.login();
    await h.setup.setKey("session-1", "test-key");
    h.control.activate.mockRejectedValueOnce(new Error("temporary_failure"));
    await expect(
      h.setup.selectPal("session-1", "pal-1", false),
    ).rejects.toThrow("temporary_failure");
    expect(
      (await h.setup.bindingForSession("session-1")).connection,
    ).toBeTruthy();
    await h.setup.selectPal("session-1", "pal-1", false);
    expect(h.control.enroll).toHaveBeenCalledTimes(1);
    expect(h.control.activate).toHaveBeenCalledTimes(2);
  });

  it("rejects a second owner on an occupied local binding and revokes their unusable grant", async () => {
    const h = fixture();
    const original = await h.ready();
    h.control.pollLogin.mockImplementation(async () => ({
      status: "approved",
      accessToken: "other-access",
      projectId: "project",
      projectName: "Pilot",
      expiresIn: 3600,
      grant: { ...h.grant("other-owner"), phone: "+15555550102" },
    }));
    await h.setup.startLogin("other");
    await expect(h.setup.pollLogin("other")).rejects.toThrow("line_occupied");
    expect(h.control.revokeGrant).toHaveBeenCalledWith("refresh-other-owner");
    expect((await h.store.get<Binding>("bindings", original.id))?.status).toBe(
      "ready",
    );
  });
});

describe("disconnect and authorization races", () => {
  it("removes saved credentials and every session pending key after calls finish", async () => {
    const h = fixture();
    const b = await h.ready();
    await h.login("session-2");
    await h.setup.setKey("session-1", "pending-one");
    await h.setup.setKey("session-2", "pending-two");
    await h.store.put("calls", {
      id: "call",
      bindingId: b.id,
      terminal: false,
    });
    await h.setup.disconnect("session-1");
    expect((await h.setup.status("session-1")).step).toBe("disconnecting");
    for (const session of await h.store.list<Setup>("setups"))
      expect(session.pendingKey).toBeUndefined();
    await h.setup.finishDisconnect(b.id);
    expect(h.control.revokeGrant).not.toHaveBeenCalled();
    await h.store.put("calls", { id: "call", bindingId: b.id, terminal: true });
    await h.setup.finishDisconnect(b.id);
    expect(h.control.revokeGrant).toHaveBeenCalledWith("refresh-device-2");
    const final = await h.store.get<Binding>("bindings", b.id);
    expect(final?.status).toBe("disconnected");
    expect(final?.grant).toBe("");
    expect(final?.tavusKey).toBeUndefined();
    expect(final?.connection).toBeUndefined();
    expect(final?.recovery).toBeUndefined();
    expect(final?.phone).toBe("");
    await h.setup.disconnect("session-2");
    await h.setup.finishDisconnect(b.id);
    expect((await h.setup.status("session-2")).step).toBe("disconnected");
    expect(h.control.revokeGrant).toHaveBeenCalledTimes(1);
  });

  it("does not resurrect a binding when returning login finishes after disconnect", async () => {
    const h = fixture();
    const b = await h.ready();
    const adopting = deferred<void>();
    h.control.adoptGrant.mockReturnValue(adopting.promise);
    await h.setup.startLogin("returning");
    const polling = h.setup.pollLogin("returning");
    const rejected = expect(polling).rejects.toThrow("cleanup_pending");
    await vi.waitFor(() =>
      expect(h.control.adoptGrant).toHaveBeenCalledTimes(1),
    );
    await h.setup.disconnect("session-1");
    await h.setup.finishDisconnect(b.id);
    adopting.resolve();
    await rejected;
    expect((await h.store.get<Binding>("bindings", b.id))?.status).toBe(
      "disconnected",
    );
    expect(h.control.revokeGrant).toHaveBeenCalledWith("refresh-device-2");
  });

  it("does not retain a key whose validation completes after disconnect", async () => {
    const h = fixture();
    const b = await h.ready();
    const listing = deferred<Pal[]>();
    h.tavus.listPals.mockReturnValue(listing.promise);
    const setting = h.setup.setKey("session-1", "late-key");
    const rejected = expect(setting).rejects.toThrow("connection_disabled");
    await vi.waitFor(() => expect(h.tavus.listPals).toHaveBeenCalledTimes(3));
    await h.setup.disconnect("session-1");
    await h.setup.finishDisconnect(b.id);
    listing.resolve([{ id: "pal-1", name: "Alex", faceId: "face-1" }]);
    await rejected;
    expect(
      (await h.store.get<Setup>("setups", "session-1"))?.pendingKey,
    ).toBeUndefined();
  });

  it("refuses PAL and key changes during a nonterminal call", async () => {
    const h = fixture();
    const b = await h.ready();
    await h.store.put("calls", {
      id: "call",
      bindingId: b.id,
      terminal: false,
    });
    await expect(h.setup.setKey("session-1", "new-key")).rejects.toThrow(
      "call_in_progress",
    );
    await expect(h.setup.selectPal("session-1", "pal-2", true)).rejects.toThrow(
      "call_in_progress",
    );
    expect(h.control.enroll).toHaveBeenCalledTimes(1);
  });
});
