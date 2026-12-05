import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  TavusClient,
  TavusError,
  verifyCallback,
} from "../src/tavus/client.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const create = {
  palId: "pal-1",
  faceId: "face-1",
  name: "opaque-call-1",
  participantTag: "opaque-owner",
  callbackUrl: "https://connector.example/webhooks/tavus",
  callbackSecret: "secret",
  maxDurationSeconds: 120,
};

describe("Tavus API boundary", () => {
  it("paginates owned PALs and projects only safe selection fields", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          data: [
            {
              pal_id: "p1",
              pal_name: "PAL One",
              default_face_id: "f1",
              system_prompt: "private",
              layers: { api_key: "private-key" },
            },
          ],
          total_count: 2,
        }),
      )
      .mockResolvedValueOnce(
        json({ data: [{ pal_id: "p2", pal_name: "PAL Two" }], total_count: 2 }),
      );
    const pals = await new TavusClient(fetcher).listPals("key");
    expect(pals).toEqual([
      { id: "p1", name: "PAL One", faceId: "f1" },
      { id: "p2", name: "PAL Two", faceId: null },
    ]);
    expect(String(fetcher.mock.calls[0]![0])).toContain(
      "pal_type=user&page=1&limit=100",
    );
    expect(String(fetcher.mock.calls[1]![0])).toContain("page=2");
    expect(JSON.stringify(pals)).not.toContain("private");
  });
  it("accepts an empty account but rejects incomplete pagination", async () => {
    expect(
      await new TavusClient(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(json({ data: [], total_count: 0 })),
      ).listPals("key"),
    ).toEqual([]);
    await expect(
      new TavusClient(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(json({ data: [], total_count: 2 })),
      ).listPals("key"),
    ).rejects.toThrow("tavus_invalid");
  });
  it("rejects duplicate PAL ids and missing pagination metadata", async () => {
    const repeated = { pal_id: "p", pal_name: "A" };
    await expect(
      new TavusClient(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(
            json({ data: [repeated, repeated], total_count: 2 }),
          ),
      ).listPals("key"),
    ).rejects.toThrow("tavus_invalid");
    await expect(
      new TavusClient(
        vi.fn<typeof fetch>().mockResolvedValue(json({ data: [] })),
      ).listPals("key"),
    ).rejects.toThrow("tavus_invalid");
  });
  it("creates a private full conversation with a hard duration and no recording", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({
          conversation_id: "c1",
          conversation_url: "https://tavus.daily.co/c1",
          meeting_token: "token",
          status: "active",
        }),
      );
    expect(
      await new TavusClient(fetcher).createConversation("key", create),
    ).toEqual({
      id: "c1",
      url: "https://tavus.daily.co/c1",
      meetingToken: "token",
      status: "active",
    });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body).toMatchObject({
      pal_id: "pal-1",
      face_id: "face-1",
      require_auth: true,
      max_participants: 2,
      participant_tags: ["opaque-owner"],
      callback_secret: "secret",
      properties: {
        max_call_duration: 120,
        enable_recording: false,
        auto_start_recording: false,
      },
    });
    expect(body).not.toHaveProperty("audio_only");
    expect(body).not.toHaveProperty("conversational_context");
    expect(fetcher.mock.calls[0]![1]!.redirect).toBe("error");
  });
  it("omits participant memory without opt-in", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({
          conversation_id: "c1",
          conversation_url: "https://tavus.daily.co/c1",
          meeting_token: "token",
          status: "active",
        }),
      );
    const { participantTag: _, ...stateless } = create;
    await new TavusClient(fetcher).createConversation("key", stateless);
    expect(
      JSON.parse(String(fetcher.mock.calls[0]![1]!.body)),
    ).not.toHaveProperty("participant_tags");
  });
  it("does not retry a possibly created room or expose provider messages", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("private URL and key"));
    try {
      await new TavusClient(fetcher).createConversation("key", create);
      expect.fail();
    } catch (error) {
      expect(error).toBeInstanceOf(TavusError);
      expect(error).toMatchObject({
        kind: "network",
        ambiguous: true,
        message: "tavus_network",
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(
      new TavusClient(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(json({ message: "private" }, 401)),
      ).listPals("key"),
    ).rejects.toMatchObject({
      kind: "unauthorized",
      message: "tavus_unauthorized",
    });
  });
  it("marks malformed create success as ambiguous and rejects non-Daily rooms", async () => {
    await expect(
      new TavusClient(
        vi.fn<typeof fetch>().mockResolvedValue(json(null)),
      ).createConversation("key", create),
    ).rejects.toMatchObject({ ambiguous: true });
    for (const url of [
      "https://attacker.example/c1",
      "http://tavus.daily.co/c1",
    ]) {
      await expect(
        new TavusClient(
          vi
            .fn<typeof fetch>()
            .mockResolvedValue(
              json({
                conversation_id: "c1",
                conversation_url: url,
                meeting_token: "token",
                status: "active",
              }),
            ),
        ).createConversation("key", create),
      ).rejects.toMatchObject({ ambiguous: true });
    }
  });
  it("reconciles all exact-name matches including ended rooms and ends by id", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          data: [
            {
              conversation_id: "c1",
              conversation_name: "opaque",
              status: "ended",
            },
          ],
          total_count: 2,
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [
            {
              conversation_id: "c2",
              conversation_name: "other",
              status: "active",
            },
          ],
          total_count: 2,
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const client = new TavusClient(fetcher);
    expect(await client.findConversations("key", "opaque")).toEqual([
      { id: "c1", status: "ended" },
    ]);
    await client.endConversation("key", "c1");
    expect(String(fetcher.mock.calls[2]![0])).toBe(
      "https://tavusapi.com/v2/conversations/c1/end",
    );
  });
  it("reads minimal conversation status and verifies its call identity", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          conversation_id: "c1",
          status: "active",
          events: [{ transcript: "private" }],
        }),
      )
      .mockResolvedValueOnce(json({ conversation_id: "c1", status: "ended" }))
      .mockResolvedValueOnce(
        json({ conversation_id: "c-other", status: "ended" }),
      )
      .mockResolvedValueOnce(
        json({ conversation_id: "c1", status: "unknown" }),
      );
    const client = new TavusClient(fetcher);
    expect(await client.conversationStatus("key", "c1")).toBe("active");
    expect(String(fetcher.mock.calls[0]![0])).toBe(
      "https://tavusapi.com/v2/conversations/c1?verbose=false",
    );
    expect(await client.conversationStatus("key", "c1")).toBe("ended");
    await expect(client.conversationStatus("key", "c1")).rejects.toThrow(
      "tavus_invalid",
    );
    await expect(client.conversationStatus("key", "c1")).rejects.toThrow(
      "tavus_invalid",
    );
  });
  it("caps streamed provider responses at one MiB, cancels them, and preserves create uncertainty", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(600_000));
      },
      cancel,
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(stream));
    await expect(
      new TavusClient(fetcher).createConversation("key", create),
    ).rejects.toMatchObject({ kind: "invalid", ambiguous: true });
    expect(cancel).toHaveBeenCalledOnce();
    const declared = new Response("{}", {
      headers: { "content-length": "1048577" },
    });
    await expect(
      new TavusClient(
        vi.fn<typeof fetch>().mockResolvedValue(declared),
      ).conversationStatus("key", "c1"),
    ).rejects.toThrow("tavus_invalid");
  });
});

describe("signed callbacks", () => {
  it("authenticates exact bytes, discards transcripts, and returns a stable dedupe key", () => {
    const raw = Buffer.from(
      JSON.stringify({
        conversation_id: "c1",
        event_type: "system.shutdown",
        timestamp: "2026-12-05T00:00:00Z",
        properties: { transcript: "private" },
      }),
    );
    const signature = createHmac("sha256", "secret").update(raw).digest("hex");
    const event = verifyCallback(raw, signature, "secret");
    expect(event).toMatchObject({
      conversationId: "c1",
      eventType: "system.shutdown",
    });
    expect(JSON.stringify(event)).not.toContain("private");
    expect(verifyCallback(raw, signature, "secret")).toEqual(event);
    expect(
      verifyCallback(
        Buffer.concat([raw, Buffer.from(" ")]),
        signature,
        "secret",
      ),
    ).toBeNull();
    expect(verifyCallback(raw, undefined, "secret")).toBeNull();
    expect(verifyCallback(raw, "not-a-signature", "secret")).toBeNull();
    expect(verifyCallback(raw, signature, "wrong")).toBeNull();
  });
});
