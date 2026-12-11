import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startMachineProxies, type MachineProxies } from "./machine-proxies.js";

const servers: http.Server[] = [];
const started: MachineProxies[] = [];

afterEach(async () => {
  await Promise.all(started.splice(0).map((proxies) => proxies.close()));
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      ),
  );
});

async function upstream(): Promise<{
  url: string;
  authorizations: Array<string | undefined>;
}> {
  const authorizations: Array<string | undefined> = [];
  const server = http.createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    response.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    authorizations,
  };
}

async function status(url: string): Promise<number> {
  const response = await fetch(url, { method: "POST", body: "{}" });
  await response.text();
  return response.status;
}

async function start(
  args: Omit<Parameters<typeof startMachineProxies>[0], "hostKey">,
): Promise<MachineProxies> {
  const proxies = await startMachineProxies({ hostKey: "host-key", ...args });
  started.push(proxies);
  return proxies;
}

const GATEWAY_ROUTE = "/api/v1/plugins/bb--mcp-gateway/http/mcp";

describe("startMachineProxies", () => {
  it("gives a daemon sharing the server's data dir a signed plugin route proxy and no full proxy", async () => {
    const server = await upstream();
    const target = { url: server.url, headers: {} };
    const proxies = await start({
      routes: { active: () => target, candidates: () => [target] },
      serverHeaders: undefined,
      sharesServerDataDir: true,
    });

    expect(proxies.serverUrl).toBeNull();
    const pluginRoutes = proxies.pluginRouteProxy;
    if (pluginRoutes === null) throw new Error("no plugin route proxy");
    expect(pluginRoutes.admit(GATEWAY_ROUTE)).toBe(true);
    expect(await status(`${pluginRoutes.url}${GATEWAY_ROUTE}`)).toBe(200);
    expect(await status(`${pluginRoutes.url}/rpc`)).toBe(403);
    expect(server.authorizations).toEqual(["Bearer host-key"]);
  });

  it("keeps a desktop launcher joined through bb connect on its full signed proxy only", async () => {
    const server = await upstream();
    const target = {
      url: server.url,
      headers: { "x-bb-connect-machine": "machine-credential" },
    };
    const proxies = await start({
      routes: { active: () => target, candidates: () => [target] },
      serverHeaders: target.headers,
      sharesServerDataDir: false,
    });

    expect(proxies.pluginRouteProxy).toBeNull();
    expect(proxies.serverUrl).not.toBeNull();
    expect(await status(`${proxies.serverUrl}${GATEWAY_ROUTE}`)).toBe(200);
    expect(server.authorizations).toEqual(["Bearer host-key"]);
  });

  it("signs a daemon with its own data dir through the full proxy only", async () => {
    const server = await upstream();
    const target = { url: server.url, headers: {} };
    const proxies = await start({
      routes: { active: () => target, candidates: () => [target] },
      serverHeaders: undefined,
      sharesServerDataDir: false,
    });

    expect(proxies.pluginRouteProxy).toBeNull();
    expect(await status(`${proxies.serverUrl}/api/v1/threads`)).toBe(200);
    expect(server.authorizations).toEqual(["Bearer host-key"]);
  });

  it("adds the plugin route proxy beside an unsigned full proxy when the shared server has several routes", async () => {
    const server = await upstream();
    const target = { url: server.url, headers: {} };
    const proxies = await start({
      routes: {
        active: () => target,
        candidates: () => [
          target,
          { url: "http://192.168.1.5:1", headers: {} },
        ],
      },
      serverHeaders: undefined,
      sharesServerDataDir: true,
    });

    const pluginRoutes = proxies.pluginRouteProxy;
    if (pluginRoutes === null || proxies.serverUrl === null) {
      throw new Error("expected both proxies");
    }
    pluginRoutes.admit(GATEWAY_ROUTE);
    expect(await status(`${proxies.serverUrl}/api/v1/threads`)).toBe(200);
    expect(await status(`${pluginRoutes.url}${GATEWAY_ROUTE}`)).toBe(200);
    expect(server.authorizations).toEqual([undefined, "Bearer host-key"]);
  });

  it("closes every listener it started", async () => {
    const server = await upstream();
    const target = { url: server.url, headers: {} };
    const proxies = await startMachineProxies({
      hostKey: "host-key",
      routes: { active: () => target, candidates: () => [target] },
      serverHeaders: undefined,
      sharesServerDataDir: true,
    });
    const url = proxies.pluginRouteProxy?.url;
    await proxies.close();
    await expect(fetch(`${url}${GATEWAY_ROUTE}`)).rejects.toThrow();
  });
});
