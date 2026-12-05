/** Loopback-only synthetic page gallery. No control-plane, database, or provider clients. */
import { serve } from "@hono/node-server";
import { createApp, type WebServices, type WebView } from "../src/web/app.js";

const ready: WebView = {
  step: "ready",
  projectName: "Creator project",
  line: "+15555550123",
  pal: { id: "pal-one", name: "Avery", faceId: "face-one" },
  pals: [
    { id: "pal-one", name: "Avery", faceId: "face-one" },
    { id: "pal-two", name: "Morgan", faceId: "face-two" },
  ],
  minutesLeft: 50,
  callsEnabled: true,
};
export const previewViews: Record<string, WebView> = {
  start: { step: "start" },
  signin: {
    step: "signin",
    login: {
      url: "https://chert.example/connect/tavus",
      code: "ABCD-2345",
      expiresAt: Date.now() + 600000,
    },
  },
  key: { step: "key", projectName: "Creator project", line: ready.line },
  empty: { step: "pals", pals: [] },
  single: { step: "pals", pals: [ready.pal!] },
  multiple: { step: "pals", pals: ready.pals },
  missing: {
    step: "pals",
    pals: [{ id: "pal-missing", name: "Add a face to continue", faceId: null }],
  },
  ready,
  busy: { ...ready, callsEnabled: false, notice: "line_busy" },
  allowance: {
    ...ready,
    callsEnabled: false,
    minutesLeft: 0,
    notice: "allowance_exhausted",
  },
  disconnecting: { step: "disconnecting" },
  disconnected: { step: "disconnected" },
};
const port = Number(process.argv[2] ?? 4317);
const config = {
  publicOrigin: `http://127.0.0.1:${port}`,
  sessionSecret: "synthetic-preview-only-never-production",
};
serve(
  {
    hostname: "127.0.0.1",
    port,
    fetch: async (request) => {
      const query = new URL(request.url).searchParams.get("state");
      const cookieState = request.headers
        .get("cookie")
        ?.match(/(?:^|;\s*)tavus_preview=([a-z]+)/)?.[1];
      const state = query ?? cookieState ?? "start";
      const view = previewViews[state] ?? previewViews.start!;
      const noop = async () => {};
      const services: WebServices = {
        status: async () => structuredClone(view),
        startLogin: noop,
        pollLogin: noop,
        setKey: noop,
        refreshPals: noop,
        selectPal: noop,
        disconnect: noop,
        callback: async () => false,
      };
      const response = await createApp(services, config).fetch(request);
      if (query && previewViews[query])
        response.headers.append(
          "set-cookie",
          `tavus_preview=${query}; Path=/; SameSite=Lax`,
        );
      return response;
    },
  },
  () => console.log(`Synthetic preview: ${config.publicOrigin}/?state=start`),
);
