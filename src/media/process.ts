import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { roomToken, type LiveKitConfig } from "./rooms.js";

export interface MediaStart {
  callId: string;
  conversationUrl: string;
  meetingToken: string;
  roomName: string;
  bridgeIdentity: string;
  agentIdentity: string;
  expiresAt: number;
}
export interface MediaHandle {
  ready: Promise<void>;
  enable(): Promise<void>;
  stop(): Promise<void>;
  ended: Promise<void>;
}
export interface Media {
  start(input: MediaStart): Promise<MediaHandle>;
}
export interface ProcessMediaConfig extends LiveKitConfig {
  python: string;
  script: string;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A worker can fail before its caller starts awaiting readiness.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** One child per call: credentials travel over stdin, never argv, environment or logs. */
export class ProcessMedia implements Media {
  constructor(private readonly config: ProcessMediaConfig) {}
  async start(input: MediaStart): Promise<MediaHandle> {
    const agentToken = await roomToken(
      this.config,
      input.roomName,
      input.agentIdentity,
      input.expiresAt,
    );
    const child = spawn(this.config.python, ["-u", this.config.script], {
      stdio: ["pipe", "pipe", "ignore"],
      // Do not pass API keys, database credentials or the parent's environment to the worker.
      env: { PATH: process.env.PATH, PYTHONUNBUFFERED: "1", RUST_LOG: "off" },
    });
    const ready = deferred(),
      enabled = deferred(),
      ended = deferred();
    let exited = false,
      stopping = false,
      enabling = false;
    let enableTimer: ReturnType<typeof setTimeout> | undefined;
    const fail = () => {
      ready.reject(new Error("media_worker_failed"));
      enabled.reject(new Error("media_worker_failed"));
    };
    const startTimer = setTimeout(() => {
      fail();
      void stop();
    }, this.config.startTimeoutMs ?? 15_000);
    startTimer.unref();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.length > 512) {
        fail();
        void stop();
        return;
      }
      let event: { type?: string };
      try {
        event = JSON.parse(line) as { type?: string };
      } catch {
        fail();
        void stop();
        return;
      }
      if (event.type === "ready") {
        clearTimeout(startTimer);
        ready.resolve();
      } else if (event.type === "enabled") {
        if (enableTimer) clearTimeout(enableTimer);
        enabled.resolve();
      } else if (event.type === "error") {
        fail();
        void stop();
      } else if (event.type === "ended") {
        void stop();
      }
    });
    const onExit = () => {
      if (exited) return;
      exited = true;
      clearTimeout(startTimer);
      if (enableTimer) clearTimeout(enableTimer);
      lines.close();
      fail();
      ended.resolve();
    };
    child.once("error", onExit);
    child.once("exit", onExit);
    child.stdin.on("error", () => {
      fail();
      void stop();
    });
    const send = (message: object) => {
      if (exited || child.stdin.destroyed)
        throw new Error("media_worker_stopped");
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const stop = async () => {
      if (exited) return;
      if (!stopping) {
        stopping = true;
        try {
          send({ type: "stop" });
          child.stdin.end();
        } catch {
          child.kill("SIGTERM");
        }
        const kill = setTimeout(() => {
          child.kill("SIGKILL");
        }, this.config.stopTimeoutMs ?? 5000);
        kill.unref();
        void ended.promise.finally(() => clearTimeout(kill));
      }
      await ended.promise;
    };
    send({
      type: "start",
      ...input,
      livekitUrl: this.config.livekitUrl,
      agentToken,
    });
    return {
      ready: ready.promise,
      ended: ended.promise,
      stop,
      enable: async () => {
        await ready.promise;
        if (stopping || exited) throw new Error("media_worker_stopped");
        if (!enabling) {
          enabling = true;
          enableTimer = setTimeout(() => {
            fail();
            void stop();
          }, this.config.startTimeoutMs ?? 15_000);
          enableTimer.unref();
          send({ type: "enable" });
        }
        await enabled.promise;
      },
    };
  }
}
