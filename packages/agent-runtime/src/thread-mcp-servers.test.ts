import { describe, expect, it } from "vitest";
import {
  resolveThreadMcpServers,
  toolsForSession,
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
      plugins: new Set(["gateway", "docs"]),
    });
  });

  it("addresses an admitted plugin route through the plugin route proxy and leaves BB_SERVER_URL to the rest", () => {
    const admitted: string[] = [];
    const otherRoute = {
      name: "other",
      url: { serverPath: "/api/v1/plugins/other/http/mcp" },
      headers: {},
      source: { plugin: "other" },
    };
    expect(
      resolveThreadMcpServers(
        [routeServer, otherRoute, remoteServer],
        { BB_SERVER_URL: "http://127.0.0.1:4100" },
        {
          url: "http://127.0.0.1:4200",
          admit: (serverPath) => {
            admitted.push(serverPath);
            return serverPath.startsWith("/api/v1/plugins/gateway/");
          },
        },
      ).servers.map((server) => server.url),
    ).toEqual([
      "http://127.0.0.1:4200/api/v1/plugins/gateway/http/mcp",
      "http://127.0.0.1:4100/api/v1/plugins/other/http/mcp",
      "https://docs.example/mcp",
    ]);
    expect(admitted).toEqual([
      "/api/v1/plugins/gateway/http/mcp",
      "/api/v1/plugins/other/http/mcp",
    ]);
  });

  it("keeps an admitted plugin route when the machine has no server URL", () => {
    expect(
      resolveThreadMcpServers(
        [routeServer],
        {},
        {
          url: "http://127.0.0.1:4200",
          admit: () => true,
        },
      ),
    ).toEqual({
      servers: [
        {
          type: "http",
          name: "bb",
          url: "http://127.0.0.1:4200/api/v1/plugins/gateway/http/mcp",
          headers: { "x-gateway-token": "token-1" },
        },
      ],
      dropped: [],
      plugins: new Set(["gateway"]),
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
      plugins: new Set(["docs"]),
    });
  });
});

describe("toolsForSession", () => {
  const own = { name: "own", description: "", inputSchema: {} };
  const viaGateway = {
    name: "docs__echo",
    description: "",
    inputSchema: {},
    mcpFallback: { plugin: "gateway" },
  };

  it("leaves out a plugin's stand-in tools when that plugin's MCP server is attached", () => {
    expect(toolsForSession([own, viaGateway], new Set(["gateway"]))).toEqual([
      own,
    ]);
  });

  it("keeps the stand-in tools without the marker when no server of that plugin is attached", () => {
    expect(toolsForSession([own, viaGateway], new Set(["docs"]))).toEqual([
      own,
      { name: "docs__echo", description: "", inputSchema: {} },
    ]);
    expect(toolsForSession(undefined, new Set())).toBeUndefined();
  });
});
