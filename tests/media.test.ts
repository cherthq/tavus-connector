import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProcessMedia, type MediaHandle } from "../src/media/process.js";
import { identities, roomToken } from "../src/media/rooms.js";

const config = {
  livekitUrl: "wss://media.example.test",
  livekitApiKey: "test-key",
  livekitApiSecret: "test-secret-at-least-32-characters",
};
const input = {
  callId: "test-call",
  conversationUrl: "https://tavus.daily.co/private",
  meetingToken: "never-log-token",
  ...identities("test-call"),
  expiresAt: Date.now() + 60_000,
};
let directory: string | undefined;
const handles: MediaHandle[] = [];
afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.stop()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function fakeWorker(source: string, timeout = 1000) {
  directory = await mkdtemp(join(tmpdir(), "tavus-worker-test-"));
  const script = join(directory, "worker.py");
  await writeFile(script, source);
  const media = new ProcessMedia({
    ...config,
    script,
    python: "python3",
    startTimeoutMs: timeout,
    stopTimeoutMs: 50,
  });
  const handle = await media.start({
    ...input,
    expiresAt: Date.now() + 60_000,
  });
  handles.push(handle);
  return handle;
}

describe("media process boundary", () => {
  it("keeps credentials off argv/environment, gates enable, and stops idempotently", async () => {
    const handle = await fakeWorker(`import json,os,sys
start=json.loads(sys.stdin.readline())
assert start['meetingToken']=='never-log-token'
assert 'never-log-token' not in str(sys.argv)
assert 'TAVUS_API_KEY' not in os.environ
assert start['agentToken'] and start['agentIdentity'] != start['bridgeIdentity']
print('{"type":"ready"}',flush=True)
assert json.loads(sys.stdin.readline())['type']=='enable'
print('{"type":"enabled"}',flush=True)
assert json.loads(sys.stdin.readline())['type']=='stop'
`);
    await handle.ready;
    await Promise.all([handle.enable(), handle.enable()]);
    await Promise.all([handle.stop(), handle.stop()]);
    await handle.ended;
    await expect(handle.enable()).rejects.toThrow("media_worker_stopped");
  });

  it("bounds a stuck worker and redacts worker errors", async () => {
    const handle = await fakeWorker(
      `import sys,time
sys.stdin.readline()
time.sleep(30)
`,
      40,
    );
    await expect(handle.ready).rejects.toThrow("media_worker_failed");
    await handle.ended;
  });

  it("rejects a worker that exits between readiness and enable", async () => {
    const handle = await fakeWorker(`import sys
sys.stdin.readline()
print('{"type":"ready"}',flush=True)
`);
    await handle.ready;
    await handle.ended;
    await expect(handle.enable()).rejects.toThrow("media_worker_stopped");
  });

  it("does not disclose arbitrary worker output in errors", async () => {
    const handle = await fakeWorker(`import sys
sys.stdin.readline()
print('https://private.example?token=secret',flush=True)
`);
    await expect(handle.ready).rejects.toThrow(/^media_worker_failed$/);
  });
});

describe("room credentials", () => {
  it("scopes the token to one participant and room with bounded lifetime", async () => {
    const token = await roomToken(
      config,
      "tavus-call",
      "chert-call",
      Date.now() + 10 * 60_000,
    );
    const claims = JSON.parse(
      Buffer.from(token.split(".")[1]!, "base64url").toString(),
    );
    expect(claims.sub).toBe("chert-call");
    expect(claims.video).toEqual({
      room: "tavus-call",
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    });
    expect(claims.exp - claims.nbf).toBeLessThanOrEqual(7200);
    expect(claims.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 600);
  });

  it("rejects expired tokens and unsafe room identifiers", async () => {
    await expect(
      roomToken(config, "room", "identity", Date.now() - 1),
    ).rejects.toThrow("media_expired");
    expect(() => identities("../another-room")).toThrow("invalid_call_id");
    expect(identities("call").agentIdentity).not.toBe(
      identities("call").bridgeIdentity,
    );
  });
});
