import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import QRCode from "qrcode";
import type { Pal } from "../tavus/client.js";
import { TavusError } from "../tavus/client.js";
import { ASSETS } from "./assets.js";
import { page } from "./pages.js";
import { recoveryMessage } from "./recovery.js";
import { ChertError } from "../chert/control.js";

export interface WebView {
  step:
    | "start"
    | "signin"
    | "key"
    | "pals"
    | "ready"
    | "disconnecting"
    | "disconnected";
  notice?: string;
  login?: { url: string; code: string; expiresAt: number };
  projectName?: string;
  line?: string;
  pals?: Pal[];
  pal?: Pal;
  minutesLeft?: number | null;
  memoryEnabled?: boolean;
  callsEnabled?: boolean;
}
export interface WebServices {
  status(sessionId?: string): Promise<WebView>;
  startLogin(sessionId: string): Promise<void>;
  pollLogin(sessionId: string): Promise<void>;
  setKey(sessionId: string, key: string): Promise<void>;
  refreshPals(sessionId: string): Promise<void>;
  selectPal(
    sessionId: string,
    palId: string,
    memoryEnabled: boolean,
  ): Promise<void>;
  disconnect(sessionId: string): Promise<void>;
  callback(raw: Uint8Array, signature: string | undefined): Promise<boolean>;
}
export interface WebConfig {
  publicOrigin: string;
  sessionSecret: string;
}
type Env = { Variables: { sessionId: string; csrf: string; nonce: string } };
const equal = (a: string, b: string): boolean => {
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const dialable = (line: string | undefined): line is string =>
  Boolean(
    line &&
    (/^\+[1-9]\d{7,14}$/.test(line) ||
      /^[a-z\d.!#$%*+/=?^_`{|}~-]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(line)),
  );
const vcard = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");

export function createApp(services: WebServices, config: WebConfig): Hono<Env> {
  if (config.sessionSecret.length < 32)
    throw new Error("session_secret_too_short");
  const origin = new URL(config.publicOrigin).origin;
  const secure = origin.startsWith("https:");
  const cookieName = secure ? "__Host-tavus_setup" : "tavus_setup";
  const sign = (text: string) =>
    createHmac("sha256", config.sessionSecret).update(text).digest("base64url");
  const app = new Hono<Env>();
  app.use("*", async (c, next) => {
    const nonce = randomBytes(18).toString("base64");
    c.set("nonce", nonce);
    await next();
    c.header("Cache-Control", "no-store");
    c.header(
      "Content-Security-Policy",
      `default-src 'none'; img-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    );
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (secure) c.header("Strict-Transport-Security", "max-age=31536000");
    if (ASSETS.has(new URL(c.req.url).pathname))
      c.header("Cache-Control", "public, max-age=31536000, immutable");
  });
  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/assets/:name", (c) => {
    const asset = ASSETS.get(`/assets/${c.req.param("name")}`);
    if (!asset) return c.notFound();
    return c.body(new Uint8Array(asset.bytes), 200, {
      "content-type": asset.contentType,
    });
  });
  app.post("/webhooks/tavus", bodyLimit({ maxSize: 1_048_576 }), async (c) => {
    const raw = new Uint8Array(await c.req.arrayBuffer());
    return (await services.callback(raw, c.req.header("x-tavus-signature")))
      ? c.json({ ok: true })
      : c.json({ error: "Invalid callback" }, 401);
  });
  app.use("*", async (c, next) => {
    const cookie = getCookie(c, cookieName);
    const [id, signature, extra] = (cookie ?? "").split(".");
    const valid = Boolean(
      id &&
      /^[0-9a-f-]{36}$/.test(id) &&
      signature &&
      !extra &&
      equal(signature, sign(`session:${id}`)),
    );
    const sessionId = valid ? id! : randomUUID();
    c.set("sessionId", sessionId);
    c.set("csrf", sign(`csrf:${sessionId}`));
    // A new cookie alone creates no setup, grant, or provider room.
    if (c.req.method === "GET")
      setCookie(c, cookieName, `${sessionId}.${sign(`session:${sessionId}`)}`, {
        secure,
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
        maxAge: 3600,
      });
    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      (!valid ||
        c.req.header("origin") !== origin ||
        !equal(c.req.header("x-csrf-token") ?? "", c.get("csrf")))
    ) {
      return c.json(
        { error: "Your session expired. Reload this page and try again." },
        403,
      );
    }
    await next();
  });
  app.get("/", async (c) => {
    const view = await services.status(c.get("sessionId"));
    view.notice = recoveryMessage(view.notice) ?? view.notice;
    if (view.login && new URL(view.login.url).protocol !== "https:")
      throw new Error("invalid_login_url");
    if (view.line && !dialable(view.line)) view.callsEnabled = false;
    return c.html(page(view, c.get("nonce"), c.get("csrf"), origin));
  });
  app.get("/qr.svg", async (c) => {
    const view = await services.status(c.get("sessionId"));
    if (view.step !== "ready" || !view.callsEnabled || !dialable(view.line))
      return c.notFound();
    return c.body(
      await QRCode.toString(`facetime:${view.line}`, {
        type: "svg",
        margin: 3,
        errorCorrectionLevel: "M",
      }),
      200,
      { "content-type": "image/svg+xml" },
    );
  });
  app.get("/contact.vcf", async (c) => {
    const view = await services.status(c.get("sessionId"));
    if (
      view.step !== "ready" ||
      !view.callsEnabled ||
      !dialable(view.line) ||
      !view.pal
    )
      return c.notFound();
    const field = view.line.includes("@")
      ? "EMAIL;TYPE=INTERNET"
      : "TEL;TYPE=CELL";
    return c.body(
      `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${vcard(view.pal.name)}\r\n${field}:${vcard(view.line)}\r\nEND:VCARD\r\n`,
      200,
      {
        "content-type": "text/vcard; charset=utf-8",
        "content-disposition": 'attachment; filename="pal.vcf"',
      },
    );
  });
  app.use("/setup/*", bodyLimit({ maxSize: 8192 }));
  app.post("/setup/start", async (c) => {
    await services.startLogin(c.get("sessionId"));
    return c.json({ ok: true });
  });
  app.post("/setup/poll", async (c) => {
    await services.pollLogin(c.get("sessionId"));
    return c.json({ ok: true });
  });
  app.post("/setup/key", async (c) => {
    const body: unknown = await c.req.json();
    const key = (body as { key?: unknown })?.key;
    if (typeof key !== "string" || !key.trim() || key.length > 4096)
      return c.json({ error: "Enter your Tavus API key." }, 400);
    await services.setKey(c.get("sessionId"), key.trim());
    return c.json({ ok: true });
  });
  app.post("/setup/refresh", async (c) => {
    await services.refreshPals(c.get("sessionId"));
    return c.json({ ok: true });
  });
  app.post("/setup/pal", async (c) => {
    const body: unknown = await c.req.json();
    const palId = (body as { palId?: unknown })?.palId;
    if (typeof palId !== "string" || !palId || palId.length > 200)
      return c.json({ error: "Choose a PAL with a face." }, 400);
    const memory = (body as { memoryEnabled?: unknown }).memoryEnabled;
    await services.selectPal(
      c.get("sessionId"),
      palId,
      memory === true || memory === "true",
    );
    return c.json({ ok: true });
  });
  app.post("/disconnect", async (c) => {
    await services.disconnect(c.get("sessionId"));
    return c.json({ ok: true });
  });
  app.onError((error, c) => {
    const message =
      recoveryMessage(
        error instanceof ChertError ? error.code : error.message,
      ) ??
      (error instanceof ChertError && error.kind === "unauthorized"
        ? "Your Chert access ended. Connect Chert again."
        : error instanceof TavusError && error.kind === "unauthorized"
          ? "Tavus did not accept that key. Create a new key and try again."
          : error instanceof TavusError && error.kind === "rate_limited"
            ? "Tavus is busy. Wait a moment, then try again."
            : "This step could not finish. Please try again or reconnect Chert.");
    return c.json({ error: message }, 400);
  });
  return app;
}
