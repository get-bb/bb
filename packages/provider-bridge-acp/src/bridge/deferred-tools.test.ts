import type { DynamicTool } from "@bb/domain";
import { describe, expect, it } from "vitest";
import {
  planBridgeToolListing,
  readProxiedToolCall,
  searchDeferredTools,
} from "./deferred-tools.js";

function tool(
  name: string,
  descriptionChars: number,
  alwaysListed = false,
): DynamicTool {
  return {
    name,
    description: `${name} ${"d".repeat(descriptionChars)}`,
    inputSchema: {
      type: "object",
      properties: {
        note: { type: "string", description: "n".repeat(descriptionChars) },
      },
    },
    ...(alwaysListed ? { alwaysListed: true } : {}),
  };
}

function names(tools: readonly DynamicTool[]): string[] {
  return tools.map((entry) => entry.name);
}

function search(tools: DynamicTool[], input: unknown) {
  const result = searchDeferredTools(planBridgeToolListing(tools, true), input);
  return {
    bytes: Buffer.byteLength(result.text),
    parsed: JSON.parse(result.text) as {
      tools: Array<Record<string, unknown>>;
      matched: number;
    },
  };
}

describe("bb-bridge tool listing", () => {
  it("lists every tool unchanged when the agent does not defer", () => {
    const tools = [tool("a", 10, true), tool("b", 10)];
    expect(planBridgeToolListing(tools, false)).toEqual({
      listed: tools,
      deferred: [],
    });
  });

  it("defers always-listed tools that no longer fit the direct budget", () => {
    const listing = planBridgeToolListing(
      [
        tool("ask", 100, true),
        tool("huge_marked", 9_000, true),
        tool("small_marked", 100, true),
        tool("plain", 10),
      ],
      true,
    );
    expect(names(listing.listed)).toEqual([
      "ask",
      "small_marked",
      "bb_search_tools",
      "bb_call_tool",
    ]);
    expect(names(listing.deferred)).toEqual(["huge_marked", "plain"]);
  });

  it("adds no search or call tool when nothing is deferred", () => {
    expect(
      names(planBridgeToolListing([tool("ask", 10, true)], true).listed),
    ).toEqual(["ask"]);
  });
});

describe("searching deferred bb tools", () => {
  it("finds a translated description even beyond the result limit", () => {
    const tools = [
      tool("other", 10),
      { ...tool("lookup", 10), description: "検索 ツール" },
    ];
    const { parsed } = search(tools, { query: "検索", limit: 1 });
    expect(parsed.tools[0]?.name).toBe("lookup");
    expect(parsed.matched).toBe(1);
  });

  it("puts the exact name first and keeps every answer under 8 KB", () => {
    const tools = Array.from({ length: 20 }, (_, i) =>
      tool(`probe_${String(i).padStart(2, "0")}`, 1_500),
    );
    const exact = search(tools, { query: "probe_19" });
    expect(exact.parsed.tools[0]?.name).toBe("probe_19");
    expect(exact.parsed.tools[0]?.inputSchema).toBeDefined();
    const broad = search(tools, { query: "probe", limit: 20 });
    expect(broad.bytes).toBeLessThanOrEqual(8_000);
    expect(broad.parsed.matched).toBe(20);
    expect(broad.parsed.tools.length).toBeLessThan(20);
  });

  it("drops schema descriptions, then the schema, before dropping a lone large tool", () => {
    const wordy = search([tool("wordy", 5_000)], { query: "wordy" });
    expect(wordy.parsed.tools[0]?.inputSchema).toEqual({
      type: "object",
      properties: { note: { type: "string" } },
    });
    const huge = search([tool("huge", 9_000)], { query: "huge" });
    expect(huge.bytes).toBeLessThanOrEqual(8_000);
    expect(huge.parsed.tools).toHaveLength(1);
    expect(huge.parsed.tools[0]?.inputSchema).toBeUndefined();
  });
});

describe("reading a bb_call_tool call", () => {
  it("accepts arguments as an object or a JSON object string", () => {
    expect(readProxiedToolCall({ name: "t", arguments: { a: 1 } })).toEqual({
      ok: true,
      name: "t",
      arguments: { a: 1 },
    });
    expect(readProxiedToolCall({ name: "t", arguments: '{"a":1}' })).toEqual({
      ok: true,
      name: "t",
      arguments: { a: 1 },
    });
    expect(readProxiedToolCall({ name: "t" })).toMatchObject({
      ok: true,
      arguments: {},
    });
    expect(readProxiedToolCall({ name: "t", arguments: "[1]" }).ok).toBe(false);
    expect(readProxiedToolCall({ arguments: {} }).ok).toBe(false);
  });
});
