import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Calls, type CallsConfig } from "../src/calls.js";
import { MemoryStore } from "../src/store.js";
import { Sealer, fieldAad } from "../src/seal.js";
import { silentLogger } from "../src/log.js";
import { identities } from "../src/media/rooms.js";
import {
  TavusClient,
  TavusError,
  type Conversation,
  type CreateConversation,
} from "../src/tavus/client.js";
import type { SetupService } from "../src/setup.js";
import type { Binding, CallRecord } from "../src/models.js";
import type { Incoming, Cancel, Receipt } from "../src/chert/protocol.js";
import { ChertError } from "../src/chert/control.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const conversation: Conversation = {
  id: "conversation-1",
  url: "https://tavus.daily.co/private",
  meetingToken: "private-token",
  status: "active",
};
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function harness(owner = "+15555550101") {
  const store = new MemoryStore();
  const seal = new Sealer(new Map([[1, Buffer.alloc(32, 7)]]));
  const binding: Binding = {
    id: "binding",
    projectId: "project",
    projectName: "Test",
    lineId: "line",
    grant: "sealed-grant",
    phone: seal.seal(owner, fieldAad("binding", "phone")),
    line: seal.seal("+15555550999", fieldAad("binding", "line")),
    ownerDigest: seal.digest(owner, "owner"),
    tavusKey: seal.seal("private-key", fieldAad("binding", "tavusKey")),
    palId: "pal",
    faceId: "face",
    memoryEnabled: true,
    status: "ready",
    updatedAt: Date.now(),
    scope: {
      project_id: "project",
      line_id: "line",
      binding_id: "connector-binding",
      binding_epoch: 1,
      instance_id: "instance",
      connection_generation: 1,
      session_mode: "byor",
    },
  };
  await store.put("bindings", binding);
  const control = {
    lines: vi.fn(async () => [
      {
        id: "line",
        status: "available",
        supports_audio: true,
        supports_video: true,
        current_call_id: null,
      },
    ]),
    allowance: vi.fn(async () => ({ shared: true, minutes_left: 5 })),
    callReadiness: vi.fn(
      async (): Promise<"waiting" | "ready" | "terminal"> => "waiting",
    ),
    endCall: vi.fn(async () => undefined),
  };
  const setup = {
    token: vi.fn(async () => "scoped-token"),
    cleanupCall: vi.fn(async (_bindingId: string, _callId: string) => {
      await control.endCall();
      return { terminal: true };
    }),
    control,
  };
  const tavus = {
    createConversation: vi.fn(
      async (_key: string, _input: CreateConversation) => conversation,
    ),
    findConversations: vi.fn(
      async (
        _key: string,
        _name: string,
      ): Promise<Array<{ id: string; status: string }>> => [],
    ),
    endConversation: vi.fn(async (_key: string, _id: string) => undefined),
    conversationStatus: vi.fn(
      async (_key: string, _id: string): Promise<"active" | "ended"> => "ended",
    ),
  };
  const rooms = {
    create: vi.fn(
      async ({ callId }: { callId: string; expiresAt: number }) => ({
        ...identities(callId),
        livekitUrl: "wss://livekit.example.test",
        participantToken: "bridge-token",
      }),
    ),
    delete: vi.fn(async (_name: string) => undefined),
  };
  const ended = deferred<void>();
  const handle = {
    ready: Promise.resolve(),
    enable: vi.fn(async () => undefined),
    stop: vi.fn(async () => {
      ended.resolve();
    }),
    ended: ended.promise,
  };
  const media = { start: vi.fn(async (_input: unknown) => handle) };
  const config: CallsConfig = {
    enabled: true,
    maxSeconds: 180,
    publicOrigin: "https://connector.example.test",
  };
  const calls = new Calls(
    store,
    setup as unknown as SetupService,
    tavus as unknown as TavusClient,
    seal,
    rooms,
    media,
    config,
    silentLogger,
  );
  cleanups.push(() => calls.stop());
  function offer(callId = "call-1"): Incoming {
    const now = Date.now();
    return {
      ...binding.scope!,
      v: 1,
      message_id: "message",
      type: "call.incoming",
      call_id: callId,
      request_id: `request-${callId}`,
      integration_revision_id: "revision",
      from: { type: "phone_number", value: owner },
      created_at: now,
      sent_at: now,
      deadline_at: now + 10_000,
      prepare_deadline_at: now + 9000,
      remaining_ms: 10_000,
      resource_expires_at: now + 180_000,
      media: { audio: true, video: true },
    };
  }
  function cancel(frame: Incoming): Cancel {
    return {
      ...binding.scope!,
      v: 1,
      message_id: "cancel",
      type: "call.cancel",
      call_id: frame.call_id,
      request_id: frame.request_id,
      call_version: 1,
      terminal: true,
      reason: "caller_cancelled",
    };
  }
  const record = (id = "call-1") => store.get<CallRecord>("calls", id);
  return {
    store,
    seal,
    binding,
    control,
    setup,
    tavus,
    rooms,
    handle,
    media,
    config,
    calls,
    offer,
    cancel,
    record,
  };
}

describe("call admission and media readiness", () => {
  it.each([
    "wrong caller",
    "unknown caller",
    "audio only",
    "wrong project",
    "disabled",
    "disconnected",
    "no allowance",
    "no video line",
  ])("creates no provider resources for %s", async (reason) => {
    const h = await harness();
    const frame = h.offer();
    if (reason === "wrong caller")
      frame.from = { type: "phone_number", value: "+15555550102" };
    if (reason === "unknown caller") frame.from = null;
    if (reason === "audio only") frame.media.video = false;
    if (reason === "wrong project") frame.project_id = "other-project";
    if (reason === "disabled") h.config.enabled = false;
    if (reason === "disconnected") {
      h.binding.status = "disconnected";
      await h.store.put("bindings", h.binding);
    }
    if (reason === "no allowance")
      h.control.allowance.mockResolvedValue({ shared: true, minutes_left: 0 });
    if (reason === "no video line")
      h.control.lines.mockResolvedValue([
        {
          id: "line",
          status: "available",
          supports_audio: true,
          supports_video: false,
          current_call_id: null,
        },
      ]);
    expect((await h.calls.incoming(h.binding.id, frame)).action).toBe(
      "decline",
    );
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
    expect(h.rooms.create).not.toHaveBeenCalled();
  });

  it("returns one decision for simultaneous duplicates and creates one conversation", async () => {
    const h = await harness();
    const frame = h.offer();
    const [first, duplicate] = await Promise.all([
      h.calls.incoming(h.binding.id, frame),
      h.calls.incoming(h.binding.id, { ...frame, message_id: "retry" }),
    ]);
    expect(first.action).toBe("accept");
    expect(duplicate.action).toBe("accept");
    expect(h.tavus.createConversation).toHaveBeenCalledTimes(1);
    expect(h.rooms.create).toHaveBeenCalledTimes(1);
  });

  it("refuses changed caller data on an already accepted request", async () => {
    const h = await harness();
    const frame = h.offer();
    expect((await h.calls.incoming(h.binding.id, frame)).action).toBe("accept");
    const replay = {
      ...frame,
      from: { type: "phone_number" as const, value: "+15555550102" },
    };
    expect((await h.calls.incoming(h.binding.id, replay)).action).toBe(
      "decline",
    );
    expect(h.tavus.createConversation).toHaveBeenCalledTimes(1);
  });

  it("keeps Daily join gated until Chert bridge-ready, with isolated room identities", async () => {
    const h = await harness();
    const frame = h.offer();
    expect((await h.calls.incoming(h.binding.id, frame)).action).toBe("accept");
    expect(h.handle.enable).not.toHaveBeenCalled();
    expect(h.media.start).toHaveBeenCalledWith(
      expect.objectContaining({
        ...identities(frame.call_id),
        conversationUrl: conversation.url,
        meetingToken: conversation.meetingToken,
      }),
    );
    h.control.callReadiness.mockResolvedValue("ready");
    await vi.waitFor(() => expect(h.handle.enable).toHaveBeenCalledTimes(1), {
      timeout: 1500,
    });
    expect((await h.record())?.state).toBe("active");
  });

  it("keeps a live call through one transient Chert poll failure", async () => {
    const h = await harness();
    expect((await h.calls.incoming(h.binding.id, h.offer())).action).toBe(
      "accept",
    );
    h.control.callReadiness.mockResolvedValue("ready");
    await vi.waitFor(
      async () => expect((await h.record())?.state).toBe("active"),
      {
        timeout: 1500,
      },
    );
    h.control.callReadiness.mockRejectedValueOnce(
      new ChertError("server", 502, undefined),
    );
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(h.control.callReadiness.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect((await h.record())?.state).toBe("active");
    expect(h.handle.stop).not.toHaveBeenCalled();
  });

  it("ends a live call after a Chert outage outlasts the grace or on an authoritative refusal", async () => {
    const h = await harness();
    h.config.observeGraceMs = 1500;
    expect((await h.calls.incoming(h.binding.id, h.offer())).action).toBe(
      "accept",
    );
    h.control.callReadiness.mockRejectedValue(
      new ChertError("network", undefined, undefined),
    );
    await vi.waitFor(
      async () => expect((await h.record())?.terminal).toBe(true),
      {
        timeout: 4000,
      },
    );
    expect((await h.record())?.reason).toBe("observation_failed");
    const g = await harness();
    expect((await g.calls.incoming(g.binding.id, g.offer())).action).toBe(
      "accept",
    );
    g.control.callReadiness.mockRejectedValue(
      new ChertError("forbidden", 403, undefined),
    );
    await vi.waitFor(
      async () => expect((await g.record())?.terminal).toBe(true),
      {
        timeout: 1500,
      },
    );
  });

  it("caps the Tavus billing backstop to the shorter relay resource lifetime", async () => {
    const h = await harness();
    const frame = h.offer();
    frame.resource_expires_at = Date.now() + 30_000;
    expect((await h.calls.incoming(h.binding.id, frame)).action).toBe("accept");
    const limit =
      h.tavus.createConversation.mock.calls[0]![1].maxDurationSeconds;
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(30);
  });

  it("ignores a decline receipt with the wrong request or scope", async () => {
    const h = await harness();
    const frame = h.offer();
    await h.calls.incoming(h.binding.id, frame);
    const receipt: Receipt = {
      ...h.binding.scope!,
      v: 1,
      message_id: "receipt",
      type: "decision.committed",
      call_id: frame.call_id,
      request_id: "wrong-request",
      action: "decline",
      call_version: 1,
      resource_expires_at: frame.resource_expires_at,
    };
    await h.calls.committed(receipt);
    expect((await h.record())?.state).toBe("accepted");
    expect(h.tavus.endConversation).not.toHaveBeenCalled();
  });
});

describe("cleanup races and recovery", () => {
  it("remembers cancellation received while eligibility is still being checked", async () => {
    const h = await harness();
    const frame = h.offer();
    const lines = deferred<Awaited<ReturnType<typeof h.control.lines>>>();
    h.control.lines.mockReturnValue(lines.promise);
    const decision = h.calls.incoming(h.binding.id, frame);
    await vi.waitFor(() => expect(h.control.lines).toHaveBeenCalledTimes(1));
    await h.calls.cancel(h.cancel(frame));
    lines.resolve([
      {
        id: "line",
        status: "available",
        supports_audio: true,
        supports_video: true,
        current_call_id: null,
      },
    ]);
    expect((await decision).action).toBe("decline");
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
  });

  it("rechecks binding revocation after a slow eligibility lookup before creating a conversation", async () => {
    const h = await harness();
    const frame = h.offer();
    const lines = deferred<Awaited<ReturnType<typeof h.control.lines>>>();
    h.control.lines.mockReturnValue(lines.promise);
    const decision = h.calls.incoming(h.binding.id, frame);
    await vi.waitFor(() => expect(h.control.lines).toHaveBeenCalledTimes(1));
    h.binding.status = "disconnecting";
    await h.store.put("bindings", h.binding);
    await h.calls.disconnect(h.binding.id);
    lines.resolve([
      {
        id: "line",
        status: "available",
        supports_audio: true,
        supports_video: true,
        current_call_id: null,
      },
    ]);
    expect((await decision).action).toBe("decline");
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
  });

  it("cancels during conversation creation and ends the late conversation without accepting", async () => {
    const h = await harness();
    const pending = deferred<Conversation>();
    const frame = h.offer();
    h.tavus.createConversation.mockReturnValue(pending.promise);
    const decision = h.calls.incoming(h.binding.id, frame);
    await vi.waitFor(() =>
      expect(h.tavus.createConversation).toHaveBeenCalledTimes(1),
    );
    await h.calls.cancel(h.cancel(frame));
    pending.resolve(conversation);
    expect((await decision).action).toBe("decline");
    await h.calls.retryCleanup();
    expect(h.rooms.create).not.toHaveBeenCalled();
    expect(h.media.start).not.toHaveBeenCalled();
    expect(h.tavus.endConversation).toHaveBeenCalledWith(
      "private-key",
      conversation.id,
    );
    expect((await h.record())?.terminal).toBe(true);
  });

  it("does not mark terminal while room creation is pending, then deletes the late room", async () => {
    const h = await harness();
    const frame = h.offer();
    const pending = deferred<Awaited<ReturnType<typeof h.rooms.create>>>();
    h.rooms.create.mockReturnValue(pending.promise);
    const decision = h.calls.incoming(h.binding.id, frame);
    await vi.waitFor(() => expect(h.rooms.create).toHaveBeenCalledTimes(1));
    await h.calls.cancel(h.cancel(frame));
    expect((await h.record())?.terminal).toBe(false);
    pending.resolve({
      ...identities(frame.call_id),
      livekitUrl: "wss://livekit.example.test",
      participantToken: "bridge-token",
    });
    expect((await decision).action).toBe("decline");
    await h.calls.retryCleanup();
    expect(h.rooms.delete).toHaveBeenLastCalledWith(
      identities(frame.call_id).roomName,
    );
    expect(h.media.start).not.toHaveBeenCalled();
    expect((await h.record())?.terminal).toBe(true);
  });

  it("still ends provider rooms if stopping the media process rejects", async () => {
    const h = await harness();
    await h.calls.incoming(h.binding.id, h.offer());
    h.handle.stop.mockRejectedValueOnce(new Error("worker_stop_failed"));
    await h.calls.end("call-1", "disconnect").catch(() => undefined);
    expect(h.control.endCall).toHaveBeenCalled();
    expect(h.tavus.endConversation).toHaveBeenCalled();
    expect(h.rooms.delete).toHaveBeenCalled();
  });

  it("retains cleanup credentials after provider failure and scrubs them only after retry succeeds", async () => {
    const h = await harness();
    await h.calls.incoming(h.binding.id, h.offer());
    h.tavus.endConversation.mockRejectedValueOnce(new Error("timeout"));
    await h.calls.end("call-1", "caller_hangup");
    const pending = await h.record();
    expect(pending?.terminal).toBe(false);
    expect(pending?.tavusKey).toBeTruthy();
    await h.calls.retryCleanup();
    const ended = await h.record();
    expect(ended?.terminal).toBe(true);
    expect(ended?.tavusKey).toBeUndefined();
    expect(ended?.callbackSecret).toBeUndefined();
    expect(ended?.decision).toBeUndefined();
  });

  it("reconciles an uncertain create after restart without issuing a second POST", async () => {
    const h = await harness();
    h.tavus.createConversation.mockRejectedValue(
      new TavusError("network", undefined, true),
    );
    expect((await h.calls.incoming(h.binding.id, h.offer())).action).toBe(
      "decline",
    );
    expect((await h.record())?.terminal).toBe(false);
    h.tavus.findConversations.mockResolvedValue([
      { id: "late-conversation", status: "active" },
    ]);
    const restarted = new Calls(
      h.store,
      h.setup as unknown as SetupService,
      h.tavus as unknown as TavusClient,
      h.seal,
      h.rooms,
      h.media,
      h.config,
      silentLogger,
    );
    cleanups.push(() => restarted.stop());
    await restarted.recover();
    expect(h.tavus.createConversation).toHaveBeenCalledTimes(1);
    expect(h.tavus.endConversation).toHaveBeenCalledWith(
      "private-key",
      "late-conversation",
    );
    expect((await h.record())?.terminal).toBe(true);
  });

  it("settles a definite Tavus refusal that arrives after a cancel", async () => {
    const h = await harness();
    const pending = deferred<Conversation>();
    h.tavus.createConversation.mockReturnValue(pending.promise);
    const frame = h.offer();
    const decision = h.calls.incoming(h.binding.id, frame);
    await vi.waitFor(() =>
      expect(h.tavus.createConversation).toHaveBeenCalledTimes(1),
    );
    await h.calls.cancel(h.cancel(frame));
    pending.reject(new TavusError("rate_limited", 429, false));
    expect((await decision).action).toBe("decline");
    await h.calls.retryCleanup();
    const row = await h.record();
    expect(row?.terminal).toBe(true);
    expect(row?.tavusKey).toBeUndefined();
    h.tavus.createConversation.mockResolvedValue(conversation);
    expect(
      (await h.calls.incoming(h.binding.id, h.offer("call-2"))).action,
    ).toBe("accept");
  });

  it("refuses an offer whose binding finished disconnecting during eligibility", async () => {
    const h = await harness();
    const lines = deferred<Awaited<ReturnType<typeof h.control.lines>>>();
    h.control.lines.mockReturnValue(lines.promise);
    const decision = h.calls.incoming(h.binding.id, h.offer());
    await vi.waitFor(() => expect(h.control.lines).toHaveBeenCalledTimes(1));
    const b = (await h.store.get<Binding>("bindings", h.binding.id))!;
    b.status = "disconnected";
    b.grant = "";
    delete b.tavusKey;
    await h.store.put("bindings", b);
    lines.resolve([
      {
        id: "line",
        status: "available",
        supports_audio: true,
        supports_video: true,
        current_call_id: null,
      },
    ]);
    expect((await decision).action).toBe("decline");
    expect(await h.record()).toBeUndefined();
    expect(h.tavus.createConversation).not.toHaveBeenCalled();
  });

  it("blocks another call while ambiguous creation cannot be reconciled", async () => {
    const h = await harness();
    h.tavus.createConversation.mockRejectedValue(
      new TavusError("network", undefined, true),
    );
    await h.calls.incoming(h.binding.id, h.offer());
    expect(
      (await h.calls.incoming(h.binding.id, h.offer("call-2"))).action,
    ).toBe("decline");
    expect(h.tavus.createConversation).toHaveBeenCalledTimes(1);
    expect((await h.record())?.terminal).toBe(false);
  });

  it("uses the same opaque memory tag on repeat calls and isolates another owner", async () => {
    const first = await harness();
    await first.calls.incoming(first.binding.id, first.offer());
    await first.calls.end("call-1", "done");
    await first.calls.incoming(first.binding.id, first.offer("call-2"));
    const firstTag =
      first.tavus.createConversation.mock.calls[0]![1].participantTag;
    expect(
      first.tavus.createConversation.mock.calls[1]![1].participantTag,
    ).toBe(firstTag);
    expect(firstTag).toBeTruthy();
    expect(firstTag).not.toContain("15555550101");
    const second = await harness("+15555550102");
    await second.calls.incoming(second.binding.id, second.offer());
    expect(
      second.tavus.createConversation.mock.calls[0]![1].participantTag,
    ).not.toBe(firstTag);
  });
});

describe("provider terminal confirmation and authenticated callbacks", () => {
  it("does not clear credentials on queued Chert or Tavus shutdown", async () => {
    const h = await harness();
    await h.calls.incoming(h.binding.id, h.offer());
    h.setup.cleanupCall.mockResolvedValue({ terminal: false });
    h.tavus.conversationStatus.mockResolvedValue("active");
    await h.calls.end("call-1", "test");
    expect((await h.record())?.terminal).toBe(false);
    expect((await h.record())?.tavusKey).toBeTruthy();
    h.setup.cleanupCall.mockResolvedValue({ terminal: true });
    h.tavus.conversationStatus.mockResolvedValue("ended");
    await h.calls.retryCleanup();
    expect((await h.record())?.terminal).toBe(true);
    expect((await h.record())?.tavusKey).toBeUndefined();
  });
  it("handles signed system.shutdown and duplicate callbacks without retaining payloads", async () => {
    const h = await harness();
    await h.calls.incoming(h.binding.id, h.offer());
    const record = (await h.record())!;
    expect(record.decision).not.toContain("bridge-token");
    const raw = Buffer.from(
      JSON.stringify({
        event_type: "system.shutdown",
        conversation_id: conversation.id,
        timestamp: new Date().toISOString(),
        properties: { transcript: "private-transcript" },
      }),
    );
    const secret = h.seal.open(
      record.callbackSecret!,
      fieldAad(record.id, "callbackSecret"),
    );
    const signature = createHmac("sha256", secret).update(raw).digest("hex");
    expect(await h.calls.callback(raw, "0".repeat(64))).toBe(false);
    expect(await h.calls.callback(raw, signature)).toBe(true);
    expect(await h.calls.callback(raw, signature)).toBe(true);
    expect((await h.record())?.terminal).toBe(true);
    expect(JSON.stringify(await h.store.list("calls"))).not.toContain(
      "private-transcript",
    );
  });

  it("answers an unsigned webhook without reading every stored call", async () => {
    const h = await harness();
    await h.calls.incoming(h.binding.id, h.offer());
    await h.calls.end("call-1", "done");
    const list = vi.spyOn(h.store, "list");
    const raw = Buffer.from(JSON.stringify({ event_type: "system.shutdown" }));
    expect(await h.calls.callback(raw, "0".repeat(64))).toBe(false);
    expect(list).not.toHaveBeenCalledWith("calls");
  });
});

it("does not replay an accepted decision after disconnect blocks the binding", async () => {
  const h = await harness();
  const offer = h.offer();
  await h.calls.incoming(h.binding.id, offer);
  await h.store.mutate<Binding>("bindings", h.binding.id, (b) => ({
    ...b,
    status: "disconnecting",
  }));
  expect((await h.calls.incoming(h.binding.id, offer)).action).toBe("decline");
  expect(h.tavus.createConversation).toHaveBeenCalledTimes(1);
});
