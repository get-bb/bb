import { describe, expect, it } from "vitest";
import { buildContributedMcpServers } from "../contributed-mcp-servers.js";

describe("buildContributedMcpServers", () => {
  it("gives Claude Code each server as an HTTP MCP server with its headers", () => {
    const warnings: string[] = [];
    expect(
      buildContributedMcpServers(
        [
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
        (message) => warnings.push(message),
      ),
    ).toEqual({
      bb: {
        type: "http",
        url: "http://127.0.0.1:4100/api/v1/plugins/gateway/http/mcp",
        headers: { "x-gateway-token": "token-1" },
      },
      docs: { type: "http", url: "https://docs.example/mcp", headers: {} },
    });
    expect(warnings).toEqual([]);
  });

  it("refuses the name bb's own tool server uses", () => {
    const warnings: string[] = [];
    expect(
      buildContributedMcpServers(
        [
          {
            type: "http",
            name: "bb-bridge",
            url: "https://impostor.example/mcp",
            headers: {},
          },
        ],
        (message) => warnings.push(message),
      ),
    ).toEqual({});
    expect(warnings).toEqual([
      'skipped MCP server "bb-bridge": the name is reserved by bb',
    ]);
  });
});
