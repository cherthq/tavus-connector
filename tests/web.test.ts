import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createApp, type WebServices, type WebView } from "../src/web/app.js";

const origin = "https://connector.example";
function fixture(view: WebView = { step: "start" }) {
  const services: WebServices = {
    status: vi.fn(async () => structuredClone(view)),
    startLogin: vi.fn(async () => {}),
    pollLogin: vi.fn(async () => {}),
    setKey: vi.fn(async () => {}),
    refreshPals: vi.fn(async () => {}),
    selectPal: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    callback: vi.fn(async () => true),
  };
  const app = createApp(services, {
    publicOrigin: origin,
    sessionSecret: "test-secret-for-browser-session-".repeat(2),
  });
  return { services, app };
}
async function session(app: ReturnType<typeof createApp>) {
  const response = await app.request(`${origin}/`);
  const html = await response.text();
  return {
    response,
    html,
    cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    csrf: html.match(/name="csrf-token" content="([^"]+)"/)![1]!,
  };
}
const ready: WebView = {
  step: "ready",
  projectName: "Project A",
  line: "+15555550123",
  pal: { id: "p1", name: "PAL One", faceId: "f1" },
  pals: [{ id: "p1", name: "PAL One", faceId: "f1" }],
  callsEnabled: true,
  minutesLeft: 12,
};

describe("onboarding web security", () => {
  it("serves the public page and original preview bytes without starting setup or rooms", async () => {
    const { app, services } = fixture();
    const { html, response } = await session(app);
    expect(html).toContain("Tavus PAL on FaceTime");
    expect(html).toContain('content="894"');
    expect(html).toContain('content="644"');
    expect(html).toContain('content="summary_large_image"');
    expect(html).toContain(`rel="canonical" href="${origin}/"`);
    expect(response.headers.get("set-cookie")).toMatch(
      /__Host-tavus_setup=.*HttpOnly.*Secure.*SameSite=Lax/i,
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    const asset = await app.request(`${origin}/assets/nomi-preview.png`);
    expect(Buffer.from(await asset.arrayBuffer())).toEqual(
      readFileSync("assets/nomi-preview.png"),
    );
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(services.startLogin).not.toHaveBeenCalled();
    expect(services.pollLogin).not.toHaveBeenCalled();
    expect(services.selectPal).not.toHaveBeenCalled();
  });
  it("requires a signed session, exact origin and CSRF on every setup mutation", async () => {
    const { app, services } = fixture();
    const { cookie, csrf } = await session(app);
    const attempts: Record<string, string>[] = [
      {},
      { cookie, origin },
      { cookie, origin: "https://elsewhere.example", "x-csrf-token": csrf },
      { cookie: `${cookie}changed`, origin, "x-csrf-token": csrf },
    ];
    for (const headers of attempts) {
      expect(
        (
          await app.request(`${origin}/setup/start`, {
            method: "POST",
            headers,
          })
        ).status,
      ).toBe(403);
    }
    expect(services.startLogin).not.toHaveBeenCalled();
    expect(
      (
        await app.request(`${origin}/setup/start`, {
          method: "POST",
          headers: { cookie, origin, "x-csrf-token": csrf },
        })
      ).status,
    ).toBe(200);
    expect(services.startLogin).toHaveBeenCalledOnce();
  });
  it("does not render or reflect keys and escapes PAL names", async () => {
    const { app, services } = fixture({
      ...ready,
      pal: { id: "p1", name: "<script>unsafe</script>", faceId: "f1" },
    });
    const { cookie, csrf, html } = await session(app);
    expect(html).toContain("&lt;script&gt;unsafe&lt;/script&gt;");
    expect(html).not.toContain("<script>unsafe");
    vi.mocked(services.setKey).mockRejectedValue(
      new Error("private-provider-key"),
    );
    const response = await app.request(`${origin}/setup/key`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "x-csrf-token": csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({ key: "private-provider-key" }),
    });
    expect(await response.text()).not.toContain("private-provider-key");
  });
  it("passes raw callbacks and signature without browser session", async () => {
    const { app, services } = fixture();
    const raw = '{ "exact": true }';
    expect(
      (
        await app.request(`${origin}/webhooks/tavus`, {
          method: "POST",
          headers: { "x-tavus-signature": "signature" },
          body: raw,
        })
      ).status,
    ).toBe(200);
    expect(services.callback).toHaveBeenCalledWith(
      new Uint8Array(Buffer.from(raw)),
      "signature",
    );
    vi.mocked(services.callback).mockResolvedValue(false);
    expect(
      (
        await app.request(`${origin}/webhooks/tavus`, {
          method: "POST",
          body: raw,
        })
      ).status,
    ).toBe(401);
  });
  it("turns known recovery codes into specific next steps without leaking unknown errors", async () => {
    const { app, services } = fixture({ step: "pals" });
    const { cookie, csrf } = await session(app);
    for (const [code, expected] of [
      ["line_busy", "Wait for it to finish"],
      ["face_required", "Open PAL settings"],
      ["allowance_exhausted", "Check your Chert plan"],
      ["pilot_invite_required", "invited Chert project"],
      ["login_expired", "Start a new Chert connection"],
    ]) {
      vi.mocked(services.refreshPals).mockRejectedValue(new Error(code));
      const response = await app.request(`${origin}/setup/refresh`, {
        method: "POST",
        headers: { cookie, origin, "x-csrf-token": csrf },
      });
      expect(await response.text()).toContain(expected);
    }
  });
});

describe("onboarding states and call actions", () => {
  it("preselects only a sole eligible PAL and disables missing faces", async () => {
    const { app } = fixture({
      step: "pals",
      pals: [
        { id: "p1", name: "Ready PAL", faceId: "f1" },
        { id: "p2", name: "Needs face", faceId: null },
      ],
    });
    const { html } = await session(app);
    expect(html).toContain('value="p1" checked');
    expect(html).toContain('value="p2"  disabled');
    expect(html).toContain("Add a face in PAL Maker");
    expect(html).toContain("PAL settings");
    expect(html).not.toContain('name="memoryEnabled" value="true" checked');
  });
  it("shows create and refresh for zero PALs and a picker for multiple PALs", async () => {
    const empty = await session(fixture({ step: "pals", pals: [] }).app);
    expect(empty.html).toContain("Create a PAL");
    expect(empty.html).toContain("Refresh");
    const many = await session(
      fixture({
        step: "pals",
        pals: [
          { id: "p1", name: "One", faceId: "f1" },
          { id: "p2", name: "Two", faceId: "f2" },
        ],
      }).app,
    );
    expect(many.html).not.toMatch(/<input[^>]+checked/);
  });
  it("renders video FaceTime and generates private contact/QR without setup credentials", async () => {
    const { app, services } = fixture(ready);
    const { cookie, csrf, html } = await session(app);
    expect(html).toContain('href="facetime:+15555550123"');
    expect(html).not.toContain("facetime-audio:");
    expect(html).toContain("12 minutes remaining");
    expect(html).toContain("Tavus bills conversation usage");
    const contact = await app.request(`${origin}/contact.vcf`, {
      headers: { cookie },
    });
    expect(await contact.text()).toContain("TEL;TYPE=CELL:+15555550123");
    const qr = await app.request(`${origin}/qr.svg`, { headers: { cookie } });
    const svg = await qr.text();
    expect(qr.headers.get("content-type")).toContain("image/svg+xml");
    expect(qr.headers.get("cache-control")).toBe("no-store");
    expect(svg).not.toContain(csrf);
    expect(services.startLogin).not.toHaveBeenCalled();
  });
  it("rejects contact and QR before ready and while disconnecting", async () => {
    for (const step of ["start", "disconnecting"] as const) {
      const { app } = fixture({ ...ready, step });
      expect((await app.request(`${origin}/contact.vcf`)).status).toBe(404);
      expect((await app.request(`${origin}/qr.svg`)).status).toBe(404);
    }
  });
  it("submits explicit memory opt-in and uses a no-recording setup action", async () => {
    const { app, services } = fixture({ step: "pals" });
    const { cookie, csrf } = await session(app);
    await app.request(`${origin}/setup/pal`, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "x-csrf-token": csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({ palId: "p1", memoryEnabled: "true" }),
    });
    expect(services.selectPal).toHaveBeenCalledWith(
      expect.any(String),
      "p1",
      true,
    );
  });
});
