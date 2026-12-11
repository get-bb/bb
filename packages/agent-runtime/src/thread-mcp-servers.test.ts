import { describe, expect, it } from "vitest";
import {
  localAccessEnvironment,
  resolveThreadMcpServers,
} from "./thread-mcp-servers.js";

const routeServer = {
  name: "bb",
  url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
  headers: { "x-gateway-token": "token-1" },
  source: { plugin: "gateway" },
};
const remoteServer = {
  name: "docs",
  url: "https://docs.example/mcp",
  headers: {},
  source: { plugin: "docs" },
};

describe("resolveThreadMcpServers", () => {
  it("addresses a plugin route through the machine's server URL and leaves an absolute address alone", () => {
    expect(
      resolveThreadMcpServers([routeServer, remoteServer], {
        BB_SERVER_URL: "http://127.0.0.1:4100",
      }),
    ).toEqual({
      servers: [
        {
          type: "http",
          name: "bb",
          url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
          headers: { "x-gateway-token": "token-1" },
        },
        {
          type: "http",
          name: "docs",
          url: "https://docs.example/mcp",
          headers: {},
        },
      ],
      dropped: [],
    });
  });

  it("drops a plugin route when the machine has no server URL, and keeps the rest", () => {
    expect(resolveThreadMcpServers([routeServer, remoteServer], {})).toEqual({
      servers: [
        {
          type: "http",
          name: "docs",
          url: "https://docs.example/mcp",
          headers: {},
        },
      ],
      dropped: [{ name: "bb", plugin: "gateway" }],
    });
  });

  it("points a plugin route at the local access key by reference only when asked, and leaves other servers and a route's own Authorization alone", () => {
    const signed = {
      name: "signed",
      url: { serverPath: "/api/v1/plugins/signed/http/mcp" },
      headers: { Authorization: "Bearer plugin-own" },
      source: { plugin: "signed" },
    };
    const env = { BB_SERVER_URL: "http://127.0.0.1:4100" };
    expect(
      resolveThreadMcpServers(
        [routeServer, remoteServer, signed],
        env,
        true,
      ).servers.map((server) => server.headers),
    ).toEqual([
      {
        "x-gateway-token": "token-1",
        Authorization: "Bearer ${BB_LOCAL_ACCESS_TOKEN}",
      },
      {},
      { Authorization: "Bearer plugin-own" },
    ]);
    expect(
      resolveThreadMcpServers([routeServer], env).servers[0]?.headers,
    ).toEqual({ "x-gateway-token": "token-1" });
  });

  it("puts the local access key in the environment only for a route that takes it", () => {
    const env = { BB_SERVER_URL: "http://127.0.0.1:4100" };
    expect(
      localAccessEnvironment({
        mcpServers: [routeServer, remoteServer],
        baseShellEnv: env,
        localAccessToken: "bbl_secret",
      }),
    ).toEqual({ BB_LOCAL_ACCESS_TOKEN: "bbl_secret" });
    expect(
      localAccessEnvironment({
        mcpServers: [remoteServer],
        baseShellEnv: env,
        localAccessToken: "bbl_secret",
      }),
    ).toEqual({});
    expect(
      localAccessEnvironment({
        mcpServers: [routeServer],
        baseShellEnv: env,
        localAccessToken: null,
      }),
    ).toEqual({});
    expect(
      localAccessEnvironment({
        mcpServers: [routeServer],
        baseShellEnv: {},
        localAccessToken: "bbl_secret",
      }),
    ).toEqual({});
  });
});
