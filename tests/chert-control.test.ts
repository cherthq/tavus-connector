import { describe, expect, it, vi } from "vitest";
import {
  ChertControl,
  ChertError,
  retryAfterMs,
} from "../src/chert/control.js";
const project = "11111111-1111-4111-8111-111111111111";
const line = "22222222-2222-4222-8222-222222222222";
const call = "33333333-3333-4333-8333-333333333333";
const access = `fta_${"a".repeat(43)}`,
  refresh = `ftr_${"b".repeat(43)}`,
  secret = "synthetic-client-secret-".repeat(3);
const scope = {
  project_id: project,
  line_id: line,
  binding_id: call,
  binding_epoch: 1,
  instance_id: call,
  connection_generation: 1,
  session_mode: "byor",
};
const approved = {
  status: "approved",
  authorization: "tavus",
  access_token: access,
  refresh_token: refresh,
  expires_in: 900,
  project: { id: project, name: "Test project" },
  line_id: line,
  owner_phone: "+15550000101",
};
const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data }), {
    status,
    headers: { "content-type": "application/json" },
  });
const fixture = (data: unknown) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => ok(data));
  return {
    fetcher,
    control: new ChertControl("https://chert.example", fetcher, secret),
  };
};
describe("Tavus-only Chert control", () => {
  it("requires a confidential Tavus client and uses only the Tavus login route", async () => {
    expect(() => new ChertControl("https://chert.example")).toThrow(
      "tavus_client_required",
    );
    const { control, fetcher } = fixture({
      device_code: `fdc_${"c".repeat(43)}`,
      user_code: "ABCD-EFGH",
      verification_url: "https://chert.example/connect/tavus",
      verification_url_complete:
        "https://chert.example/connect/tavus?code=ABCD-EFGH",
      expires_in: 1800,
      interval: 2,
    });
    expect((await control.startLogin()).expiresIn).toBe(1800);
    expect(String(fetcher.mock.calls[0]![0])).toBe(
      "https://chert.example/api/v1/tavus/logins",
    );
    expect(fetcher.mock.calls[0]![1]?.headers).toMatchObject({
      "x-chert-tavus-client": secret,
    });
  });
  it("refuses an external sign-in destination", async () => {
    const { control } = fixture({
      device_code: `fdc_${"c".repeat(43)}`,
      user_code: "ABCD-EFGH",
      verification_url: "https://evil.example",
      verification_url_complete: "https://evil.example",
      expires_in: 1800,
      interval: 2,
    });
    await expect(control.startLogin()).rejects.toMatchObject({
      code: "login_origin_mismatch",
    });
  });
  it("requires a Tavus grant with exact credential prefixes and complete owner scope", async () => {
    const { control, fetcher } = fixture(approved);
    expect(await control.pollLogin("device")).toMatchObject({
      status: "approved",
      grant: {
        access,
        refresh,
        projectId: project,
        lineId: line,
        phone: approved.owner_phone,
      },
    });
    for (const bad of [
      { ...approved, authorization: "nomi" },
      { ...approved, access_token: `ftu_${"x".repeat(43)}` },
      { ...approved, line_id: undefined },
    ]) {
      fetcher.mockResolvedValueOnce(ok(bad));
      await expect(control.pollLogin("device")).rejects.toMatchObject({
        code: "response_invalid",
      });
    }
  });
  it("keeps pending and expired login outcomes distinct", async () => {
    const { control, fetcher } = fixture({ status: "pending" });
    expect(await control.pollLogin("device")).toEqual({ status: "pending" });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 410 }));
    expect(await control.pollLogin("device")).toEqual({ status: "expired" });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await control.pollLogin("device")).toEqual({ status: "pending" });
  });
  it("wraps scoped calls in the exact gateway and refuses CLI, project and Nomi credentials", async () => {
    const { control, fetcher } = fixture({ items: [] });
    await control.lines(access, project);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://chert.example/api/v1/tavus/request");
    expect(options?.headers).toMatchObject({
      authorization: `Bearer ${access}`,
      "x-chert-tavus-client": secret,
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      method: "GET",
      path: "/api/v1/lines",
    });
    for (const prefix of ["ftu_", "ftk_", "fna_"])
      await expect(
        control.lines(prefix + "x".repeat(43), project),
      ).rejects.toMatchObject({ code: "tavus_credential_required" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("validates enrollment returned project and line scopes", async () => {
    const { control, fetcher } = fixture({
      scope,
      state: "standby",
      credentials: {
        connection: `ftc_${"c".repeat(43)}`,
        recovery: `ftc_${"d".repeat(43)}`,
      },
    });
    expect(
      (await control.enroll(access, project, line, "tavus-connector")).scope
        .line_id,
    ).toBe(line);
    fetcher.mockResolvedValueOnce(
      ok({
        scope: { ...scope, line_id: call },
        state: "standby",
        credentials: {
          connection: `ftc_${"c".repeat(43)}`,
          recovery: `ftc_${"d".repeat(43)}`,
        },
      }),
    );
    await expect(
      control.enroll(access, project, line, "tavus-connector"),
    ).rejects.toMatchObject({ code: "response_invalid" });
  });
  it("requires exact call/project/line and a worker bridge-ready event", async () => {
    const { control, fetcher } = fixture({
      id: call,
      project_id: project,
      line_id: line,
      status: "active",
      facetime_call_events: [{ event_type: "bridge_ready", source: "worker" }],
    });
    expect(await control.callReadiness(access, project, line, call)).toBe(
      "ready",
    );
    fetcher.mockResolvedValueOnce(
      ok({
        id: call,
        project_id: project,
        line_id: project,
        status: "active",
        facetime_call_events: [],
      }),
    );
    await expect(
      control.callReadiness(access, project, line, call),
    ).rejects.toMatchObject({ code: "response_invalid" });
  });
  it("uses refresh and revocation routes without falling back after refusal", async () => {
    const { control, fetcher } = fixture(approved);
    expect((await control.refreshGrant(refresh)).access).toBe(access);
    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: "tavus_invalid" } }), {
        status: 401,
      }),
    );
    await expect(control.refreshGrant(refresh)).rejects.toBeInstanceOf(
      ChertError,
    );
    await expect(
      control.refreshGrant(`fnr_${"x".repeat(43)}`),
    ).rejects.toMatchObject({ code: "tavus_credential_required" });
    await control.revokeGrant(refresh);
    expect(fetcher.mock.calls.map((c) => String(c[0]))).toEqual([
      "https://chert.example/api/v1/tavus/refresh",
      "https://chert.example/api/v1/tavus/refresh",
      "https://chert.example/api/v1/tavus/revoke",
    ]);
  });
  it("requests bounded exact-call termination through the scoped gateway", async () => {
    const { control, fetcher } = fixture({ id: call, status: "ending" });
    await control.endCall(access, project, line, call);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
      method: "POST",
      path: `/api/v1/calls/${call}/end`,
      body: { line_id: line },
    });
  });
  it("keeps queued cleanup separate from confirmed termination after revocation", async () => {
    const { control, fetcher } = fixture({
      id: call,
      project_id: project,
      line_id: line,
      terminal: false,
    });
    expect(await control.cleanupCall(refresh, project, line, call)).toEqual({
      terminal: false,
    });
    expect(String(fetcher.mock.calls[0]![0])).toBe(
      "https://chert.example/api/v1/tavus/cleanup",
    );
    fetcher.mockResolvedValueOnce(
      ok({ id: call, project_id: project, line_id: line, terminal: true }),
    );
    expect(await control.cleanupCall(refresh, project, line, call)).toEqual({
      terminal: true,
    });
  });
  it("redacts provider refusal messages while preserving safe codes", async () => {
    const { control, fetcher } = fixture(null);
    fetcher.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "tavus_invalid",
            message: `private ${secret} ${approved.owner_phone}`,
          },
        }),
        { status: 401 },
      ),
    );
    await expect(control.lines(access, project)).rejects.toThrow(
      "chert unauthorized (tavus_invalid)",
    );
    expect(retryAfterMs("999999")).toBe(600000);
  });
});
