import { appQueryClient } from "./app-query-client";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import { setMembership } from "./membership";
import { reportSocketRpcUsage } from "./socket-rpc-usage";
import { sdk } from "./sdk";
import { callPluginRpc, fetchPluginSdkSettings } from "./plugin-sdk-hooks";

type FetchLike = Parameters<typeof callPluginRpc>[0];

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  };
}

describe("callPluginRpc", () => {
  it("opts plugin reads and writes in together and only falls back before dispatch", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ ok: true, result: "http" }),
    );
    const enable = (connectWebSockets: boolean) =>
      appQueryClient.setQueryData(systemConfigQueryKey(), {
        experiments: { connectWebSockets },
      });
    const socket = {
      readyState: 1,
      bufferedAmount: 0,
      close: vi.fn(),
      send: vi.fn((text: string) => {
        const { id } = JSON.parse(text);
        queueMicrotask(() =>
          socket.onmessage({
            data: JSON.stringify({
              id,
              status: 200,
              body: JSON.stringify({ ok: true, result: "socket" }),
            }),
          }),
        );
      }),
      onmessage: (_event: { data: string }) => {},
      onclose: () => {},
    };
    const open = vi.fn();
    vi.stubGlobal("window", {
      bbDesktop: {},
      location: { protocol: "https:", host: "bb.example" },
      addEventListener: vi.fn(),
    });
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          open();
          return socket;
        }
      },
    );
    vi.stubGlobal("fetch", fetchImpl);
    const read = () =>
      callPluginRpc(fetch, "bb--git", "svc.bb--git.status", { keys: ["env"] });
    try {
      expect(await read()).toBe("http");
      expect(open).not.toHaveBeenCalled();
      enable(true);
      const first = read();
      socket.onmessage({
        data: JSON.stringify({ ready: true, leaseMs: 30000 }),
      });
      expect(await first).toBe("socket");
      for (let i = 0; i < 10; i++) expect(await read()).toBe("socket");
      expect(await callPluginRpc(fetch, "third-party", "saveDraft", {})).toBe(
        "socket",
      );
      expect(open).toHaveBeenCalledOnce();
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(socket.send).toHaveBeenCalledTimes(12);
      const answers = [];
      for (let i = 0; i < 50; i++) answers.push(await read());
      expect(answers.filter((answer) => answer === "http")).toHaveLength(1);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      socket.send.mockImplementationOnce(() => socket.onclose());
      await expect(
        callPluginRpc(fetch, "third-party", "saveDraft", {}),
      ).rejects.toThrow(/Check the result/);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      enable(false);
      expect(await read()).toBe("http");
      expect(socket.close).toHaveBeenCalledOnce();
      enable(true);
      const report = vi
        .spyOn(sdk.system, "experimental_recordTelemetryEvent")
        .mockResolvedValue({ ok: true });
      reportSocketRpcUsage();
      reportSocketRpcUsage();
      expect(report).toHaveBeenCalledOnce();
      expect(report.mock.calls[0]?.[0]).toMatchObject({
        name: "connect_socket_usage",
        properties: {
          socket_under_100ms: expect.any(Number),
          socket_lost: 1,
          http_under_100ms: 1,
        },
      });
      const opened = open.mock.calls.length;
      setMembership(true);
      expect(await read()).toBe("http");
      expect(open).toHaveBeenCalledTimes(opened);
    } finally {
      setMembership(false);
      appQueryClient.removeQueries({ queryKey: systemConfigQueryKey() });
      vi.unstubAllGlobals();
    }
  });
  it("posts JSON to the plugin's rpc route and returns the result", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ ok: true, result: { count: 3 } }),
    );
    const result = await callPluginRpc(fetchImpl, "my plugin", "listIssues", {
      q: "open",
    });
    expect(result).toEqual({ count: 3 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/v1/plugins/my%20plugin/rpc/listIssues",
      expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ q: "open" }),
      }),
    );
  });

  it("surfaces { ok: false, error } as a thrown Error", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({ ok: false, error: "handler exploded" }, false, 500),
    );
    await expect(callPluginRpc(fetchImpl, "demo", "boom")).rejects.toThrow(
      "handler exploded",
    );
  });

  it.each([
    ["forbidden", 403],
    ["not_found", 404],
    ["conflict", 409],
    ["invalid", 422],
    ["invalid_input", 400],
  ])(
    "preserves refusal %s and HTTP %s for useRpc and query hooks",
    async (code, status) => {
      const error = {
        code,
        message: "Caller cannot write",
        issues: [{ path: ["id"], message: "Unavailable" }],
      };
      const fetchImpl = vi.fn<FetchLike>(async () =>
        jsonResponse({ ok: false, error }, false, status),
      );
      await expect(
        callPluginRpc(fetchImpl, "private", "write"),
      ).rejects.toMatchObject({ ...error, status });
    },
  );

  it.each([
    ["plugin_not_found", 404],
    ["plugin_not_running", 503],
    ["invalid_caller", 403],
    ["unsupported_media_type", 415],
  ])("gives the route failure %s its own typed code", async (code, status) => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse(
        { ok: false, error: { code, message: "Unavailable" } },
        false,
        status,
      ),
    );
    const error = await callPluginRpc(fetchImpl, "demo", "read").catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(experimental_PluginRpcCallError);
    expect(error).toMatchObject({ code, status });
  });

  it.each([
    ["future_refusal", "unknown_error", "future_refusal"],
    [undefined, "handler_error", undefined],
  ])(
    "normalizes server code %s to a typed client failure",
    async (serverCode, code, original) => {
      const fetchImpl = vi.fn<FetchLike>(async () =>
        jsonResponse(
          { ok: false, error: { code: serverCode, message: "Unavailable" } },
          false,
          500,
        ),
      );
      const error = await callPluginRpc(fetchImpl, "demo", "read").catch(
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(experimental_PluginRpcCallError);
      expect(error).toMatchObject({
        code,
        serverCode: original,
        message: "Unavailable",
        status: 500,
      });
    },
  );

  it("returns a typed transport failure when fetch rejects", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => {
      throw new TypeError("Failed to fetch");
    });
    const error = await callPluginRpc(fetchImpl, "demo", "read").catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(experimental_PluginRpcCallError);
    expect(error).toMatchObject({
      code: "transport_error",
      message: "Failed to fetch",
    });
  });

  it("rejects cyclic and non-finite inputs before fetch", async () => {
    const fetchImpl = vi.fn<FetchLike>();
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await expect(
      callPluginRpc(fetchImpl, "demo", "cyclic", cyclic),
    ).rejects.toThrow("cyclic");
    await expect(
      callPluginRpc(fetchImpl, "demo", "nonFinite", { value: Number.NaN }),
    ).rejects.toThrow("non-finite");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("falls back to an HTTP-status message for non-JSON failures", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => ({
      ok: false,
      status: 503,
      json: () => Promise.reject(new Error("not json")),
    }));
    await expect(callPluginRpc(fetchImpl, "demo", "boom")).rejects.toThrow(
      'rpc "boom" failed (HTTP 503)',
    );
  });
});

describe("fetchPluginSdkSettings", () => {
  it("keeps primitive setting values and excludes secret markers by shape", async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      jsonResponse({
        ok: true,
        schema: {},
        values: {
          greeting: "hello",
          enabled: true,
          apiKey: { set: true },
          retries: 4,
        },
      }),
    );
    await expect(fetchPluginSdkSettings(fetchImpl, "demo")).resolves.toEqual({
      greeting: "hello",
      enabled: true,
      retries: 4,
    });
    expect(fetchImpl).toHaveBeenCalledWith("/api/v1/plugins/demo/settings");
  });
});
