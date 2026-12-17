import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SERVER_ROUTE_HEAD_START_MS,
  orderServerRoutes,
  probeServerRoute,
  selectServerRoute,
  type MobileServerRoute,
} from "./route-selection";

afterEach(() => {
  vi.useRealTimers();
});

describe("orderServerRoutes", () => {
  it("deduplicates routes by normalized origin and path while keeping learned order ahead of anchors", () => {
    const lan: MobileServerRoute = {
      url: "http://192.168.0.14:38886/",
      kind: "local-network",
      providerId: "local-network",
      displayName: "Local network",
    };
    const connect: MobileServerRoute = {
      url: "https://bee.getbb.app",
      kind: "relay",
      providerId: "connect",
      displayName: "bb connect",
    };
    const anchor: MobileServerRoute = {
      url: "https://bee.getbb.app/",
      kind: "relay",
      providerId: "connect",
      displayName: "bb connect",
    };
    expect(orderServerRoutes([lan, connect], [anchor])).toEqual([lan, connect]);
  });

  it("retains the anchor fallback when the server no longer advertises it", () => {
    const lan: MobileServerRoute = {
      url: "http://192.168.0.14:38886",
      kind: "local-network",
      providerId: "local-network",
      displayName: "Local network",
    };
    const anchor: MobileServerRoute = {
      url: "https://bee.getbb.app",
      kind: "relay",
      providerId: "connect",
      displayName: "bb connect",
    };
    expect(orderServerRoutes([lan], [anchor])).toEqual([lan, anchor]);
  });
});

describe("probeServerRoute", () => {
  it("accepts a matching serverId and forwards route-specific headers", async () => {
    const seenHeaders: Record<string, string>[] = [];
    const fetchFn: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenHeaders.push(Object.fromEntries(headers.entries()));
      return Response.json({ ok: true, serverId: "srv_mac" });
    };
    const result = await probeServerRoute({
      url: "https://bee.getbb.app",
      headers: { "x-bb-connect-machine": "bbcm_secret" },
      expectedServerId: "srv_mac",
      fetchFn,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ kind: "answered", serverId: "srv_mac" });
    expect(seenHeaders[0]?.["x-bb-connect-machine"]).toBe("bbcm_secret");
  });

  it("rejects a foreign server answering with a different serverId", async () => {
    const fetchFn: typeof fetch = async () =>
      Response.json({ ok: true, serverId: "srv_other" });
    const result = await probeServerRoute({
      url: "http://192.168.0.14:38886",
      expectedServerId: "srv_mac",
      fetchFn,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      kind: "different-server",
      serverId: "srv_other",
    });
  });

  it("rejects non-bb health payloads and HTTP errors", async () => {
    const badJson = await probeServerRoute({
      url: "http://192.168.0.14:38886",
      expectedServerId: "srv_mac",
      fetchFn: async () => Response.json({ status: "ok" }),
      signal: new AbortController().signal,
    });
    expect(badJson.kind).toBe("unreachable");

    const status503 = await probeServerRoute({
      url: "http://192.168.0.14:38886",
      expectedServerId: "srv_mac",
      fetchFn: async () => new Response("offline", { status: 503 }),
      signal: new AbortController().signal,
    });
    expect(status503).toEqual({
      kind: "unreachable",
      reason: "/health returned HTTP 503",
    });
  });

  it("rejects responses redirected to a different origin", async () => {
    const response = Response.json({ ok: true, serverId: "srv_mac" });
    Object.defineProperty(response, "url", {
      value: "https://evil.example/health",
    });
    const result = await probeServerRoute({
      url: "http://192.168.0.14:38886",
      expectedServerId: "srv_mac",
      fetchFn: async () => response,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      kind: "unreachable",
      reason: "/health redirected away",
    });
  });
});

describe("selectServerRoute", () => {
  it("picks rank-0 LAN immediately without waiting for rank-1 Connect", async () => {
    vi.useFakeTimers();
    let connectAborted = false;
    const winner = await selectServerRoute(
      ["lan", "connect"],
      (route, signal) => {
        if (route === "lan") return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
          signal.addEventListener("abort", () => {
            connectAborted = true;
            resolve(false);
          });
        });
      },
    );
    expect(winner).toBe("lan");
    expect(connectAborted).toBe(true);
  });

  it("gives rank-0 LAN its head start when Connect responds faster, and still picks LAN if LAN answers in time", async () => {
    vi.useFakeTimers();
    const pending = selectServerRoute(["lan", "connect"], (route) => {
      if (route === "connect") return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(true), 200);
      });
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toBe("lan");
  });

  it("settles immediately on Connect once rank-0 LAN fails instead of waiting out the head start", async () => {
    vi.useFakeTimers();
    const started = Date.now();
    const pending = selectServerRoute(["lan", "connect"], (route) => {
      if (route === "connect") return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), 50);
      });
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(await pending).toBe("connect");
    expect(Date.now() - started).toBeLessThan(SERVER_ROUTE_HEAD_START_MS);
  });

  it("returns null when every candidate fails", async () => {
    const winner = await selectServerRoute(
      ["lan", "connect"],
      async () => false,
    );
    expect(winner).toBeNull();
  });
});
