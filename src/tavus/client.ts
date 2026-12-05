import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export interface Pal {
  id: string;
  name: string;
  faceId: string | null;
}
export interface Conversation {
  id: string;
  url: string;
  meetingToken: string;
  status: string;
}
export interface ConversationRef {
  id: string;
  status: string;
}
export interface CreateConversation {
  palId: string;
  faceId: string;
  name: string;
  participantTag?: string;
  callbackUrl: string;
  callbackSecret: string;
  maxDurationSeconds: number;
}
export type TavusErrorKind =
  "unauthorized" | "rate_limited" | "invalid" | "network" | "server";
export class TavusError extends Error {
  constructor(
    readonly kind: TavusErrorKind,
    readonly status?: number,
    readonly ambiguous = false,
  ) {
    super(`tavus_${kind}`);
    this.name = "TavusError";
  }
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TavusError("invalid");
  return value as Record<string, unknown>;
};
const string = (value: unknown): string => {
  if (typeof value !== "string" || !value.length || value.length > 8192)
    throw new TavusError("invalid");
  return value;
};
const RESPONSE_LIMIT = 1_048_576;
async function boundedJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > RESPONSE_LIMIT) {
    await response.body?.cancel();
    throw new Error("response_too_large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("response_missing");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_LIMIT) {
        await reader.cancel();
        throw new Error("response_too_large");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
}

/** Never returns provider prompts, tool settings, or embedded third-party keys. */
export class TavusClient {
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly origin = "https://tavusapi.com",
  ) {}

  private async request(
    key: string,
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<unknown> {
    if (!key || key.length > 4096 || /[\r\n]/.test(key))
      throw new TavusError("unauthorized");
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.origin), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          "x-api-key": key,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new TavusError("network", undefined, method === "POST");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new TavusError(
        response.status === 401 || response.status === 403
          ? "unauthorized"
          : response.status === 429
            ? "rate_limited"
            : response.status >= 500
              ? "server"
              : "invalid",
        response.status,
        method === "POST" && response.status >= 500,
      );
    }
    if (path.endsWith("/end")) {
      await response.body?.cancel();
      return undefined;
    }
    try {
      return await boundedJson(response);
    } catch {
      throw new TavusError("invalid", response.status, method === "POST");
    }
  }

  private async pages(
    key: string,
    path: string,
  ): Promise<Record<string, unknown>[]> {
    const result: Record<string, unknown>[] = [];
    for (let page = 1; page <= 1000; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const answer = object(
        await this.request(key, `${path}${separator}page=${page}&limit=100`),
      );
      if (
        !Array.isArray(answer.data) ||
        !Number.isSafeInteger(answer.total_count) ||
        Number(answer.total_count) < 0
      ) {
        throw new TavusError("invalid");
      }
      const rows = answer.data.map(object);
      result.push(...rows);
      if (result.length >= Number(answer.total_count)) return result;
      // Incomplete/repeated pagination must not silently hide a user's PALs or orphan a billable room.
      if (rows.length === 0) throw new TavusError("invalid");
    }
    throw new TavusError("invalid");
  }

  async listPals(key: string): Promise<Pal[]> {
    const rows = await this.pages(key, "/v2/pals?pal_type=user");
    const pals = new Map<string, Pal>();
    for (const row of rows) {
      const id = string(row.pal_id);
      if (pals.has(id)) throw new TavusError("invalid");
      pals.set(id, {
        id,
        name: string(row.pal_name),
        faceId: row.default_face_id ? string(row.default_face_id) : null,
      });
    }
    return [...pals.values()];
  }

  async createConversation(
    key: string,
    input: CreateConversation,
  ): Promise<Conversation> {
    if (
      !input.faceId ||
      !input.palId ||
      !input.name ||
      !Number.isSafeInteger(input.maxDurationSeconds) ||
      input.maxDurationSeconds <= 0 ||
      !input.callbackSecret ||
      Buffer.byteLength(input.callbackSecret) > 256 ||
      new URL(input.callbackUrl).protocol !== "https:"
    )
      throw new TavusError("invalid");
    // Deliberately no retries: reconcile a lost response by the persisted opaque name first.
    const answer = await this.request(key, "/v2/conversations", "POST", {
      pal_id: input.palId,
      face_id: input.faceId,
      conversation_name: input.name,
      ...(input.participantTag
        ? { participant_tags: [input.participantTag] }
        : {}),
      require_auth: true,
      max_participants: 2,
      callback_url: input.callbackUrl,
      callback_secret: input.callbackSecret,
      properties: {
        max_call_duration: input.maxDurationSeconds,
        participant_left_timeout: 10,
        participant_absent_timeout: 30,
        enable_recording: false,
        auto_start_recording: false,
      },
    });
    try {
      const row = object(answer);
      const url = new URL(string(row.conversation_url));
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        !url.hostname.endsWith(".daily.co")
      )
        throw new Error();
      return {
        id: string(row.conversation_id),
        url: url.toString(),
        meetingToken: string(row.meeting_token),
        status: string(row.status),
      };
    } catch {
      throw new TavusError("invalid", 200, true);
    }
  }

  async findConversations(
    key: string,
    name: string,
  ): Promise<ConversationRef[]> {
    const rows = await this.pages(key, "/v2/conversations");
    return rows
      .filter((row) => row.conversation_name === name)
      .map((row) => ({
        id: string(row.conversation_id),
        status: string(row.status),
      }));
  }

  async endConversation(key: string, id: string): Promise<void> {
    await this.request(
      key,
      `/v2/conversations/${encodeURIComponent(string(id))}/end`,
      "POST",
    );
  }

  /** An end request acknowledgment is not evidence that the provider has stopped the room. */
  async conversationStatus(
    key: string,
    id: string,
  ): Promise<"active" | "ended"> {
    const row = object(
      await this.request(
        key,
        `/v2/conversations/${encodeURIComponent(string(id))}?verbose=false`,
      ),
    );
    if (
      row.conversation_id !== id ||
      (row.status !== "active" && row.status !== "ended")
    )
      throw new TavusError("invalid");
    return row.status;
  }
}

export interface TavusCallback {
  conversationId: string;
  eventType: string;
  timestamp: string;
  dedupeKey: string;
}
/** Signature has no timestamp guarantee. Persist dedupeKey and apply monotonic call state transitions. */
export function verifyCallback(
  raw: Uint8Array,
  signature: string | undefined,
  secret: string,
): TavusCallback | null {
  if (
    !secret ||
    !signature ||
    !/^[0-9a-f]{64}$/.test(signature) ||
    raw.byteLength > 1_048_576
  )
    return null;
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null;
  try {
    const row = object(JSON.parse(Buffer.from(raw).toString("utf8")));
    const conversationId = string(row.conversation_id);
    const eventType = string(row.event_type);
    const timestamp = string(row.timestamp);
    return {
      conversationId,
      eventType,
      timestamp,
      dedupeKey: createHash("sha256")
        .update(`${conversationId}\0${eventType}\0${timestamp}`)
        .digest("hex"),
    };
  } catch {
    return null;
  }
}
