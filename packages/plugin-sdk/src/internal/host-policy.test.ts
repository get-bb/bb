import { describe, expect, it } from "vitest";
import {
  normalizeInteractionRequest,
  normalizePluginMcpServers,
} from "./host-policy.js";

describe("contributed MCP servers", () => {
  const normalize = (value: unknown) =>
    normalizePluginMcpServers({
      pluginId: "gateway",
      routePaths: new Set(["/mcp"]),
      value,
    });

  it("addresses a plugin's own route under its HTTP prefix and keeps an absolute address", () => {
    expect(normalize(null)).toEqual([]);
    expect(
      normalize([
        { name: "bb", route: "/mcp?view=all", headers: { "X-Token": "t" } },
        { name: "docs_v2", url: "https://docs.example/mcp" },
      ]),
    ).toEqual([
      {
        name: "bb",
        url: { serverPath: "/api/v1/plugins/gateway/http/mcp?view=all" },
        headers: { "X-Token": "t" },
      },
      { name: "docs_v2", url: "https://docs.example/mcp", headers: {} },
    ]);
  });

  it.each([
    ["not a list", { name: "bb", route: "/mcp" }, /must return an array/],
    [
      "too many servers",
      Array.from({ length: 17 }, (_, index) => ({
        name: `s${index}`,
        route: "/mcp",
      })),
      /exceeds the 16-server limit/,
    ],
    ["an entry that is no object", ["bb"], /output\[0\] must be an object/],
    [
      "a field bb does not pass on",
      [{ name: "bb", route: "/mcp", timeoutMs: 5 }],
      /unknown field: timeoutMs/,
    ],
    [
      "a name a harness cannot use",
      [{ name: "my server", route: "/mcp" }],
      /name must be 1 to 64 characters/,
    ],
    [
      "one name twice",
      [
        { name: "bb", route: "/mcp" },
        { name: "bb", url: "https://docs.example/mcp" },
      ],
      /names "bb" twice/,
    ],
    [
      "both a route and an address",
      [{ name: "bb", route: "/mcp", url: "https://docs.example/mcp" }],
      /exactly one of route or url/,
    ],
    ["neither a route nor an address", [{ name: "bb" }], /exactly one of/],
    [
      "a route the plugin never registered",
      [{ name: "bb", route: "/other" }],
      /"\/other" is not a route plugin "gateway" registered/,
    ],
    [
      "a route that is no path",
      [{ name: "bb", route: "mcp" }],
      /route must be the path/,
    ],
    [
      "an address that is not http",
      [{ name: "bb", url: "file:///etc/passwd" }],
      /absolute http or https address/,
    ],
    [
      "an address carrying credentials",
      [{ name: "bb", url: "https://user:pw@docs.example/mcp" }],
      /without credentials/,
    ],
    [
      "a header value that is no string",
      [{ name: "bb", route: "/mcp", headers: { "x-token": 5 } }],
      /headers\["x-token"\] must be a header value/,
    ],
    [
      "a header value with a line break",
      [{ name: "bb", route: "/mcp", headers: { "x-token": "a\r\nb: c" } }],
      /must be a header value/,
    ],
    [
      "a header name with a space",
      [{ name: "bb", route: "/mcp", headers: { "x token": "a" } }],
      /invalid header name/,
    ],
    [
      "one header twice in different case",
      [{ name: "bb", route: "/mcp", headers: { "X-A": "1", "x-a": "2" } }],
      /names "x-a" twice/,
    ],
    [
      "the header bb sets on a plugin route",
      [{ name: "bb", route: "/mcp", headers: { Authorization: "Bearer k" } }],
      /may not set "Authorization"/,
    ],
  ])("refuses %s", (_label, value, message) => {
    expect(() => normalize(value)).toThrow(message);
  });

  it("lets an outside address carry its own Authorization header", () => {
    expect(
      normalize([
        {
          name: "docs",
          url: "https://docs.example/mcp",
          headers: { Authorization: "Bearer k" },
        },
      ]),
    ).toEqual([
      {
        name: "docs",
        url: "https://docs.example/mcp",
        headers: { Authorization: "Bearer k" },
      },
    ]);
  });
});

describe("interaction request payload validation", () => {
  it.each([
    "encoding failed",
    "encoding failed at 64 KiB",
    "ui.requestInput payload exceeds 64 KiB",
  ])(
    "normalizes serialization failures regardless of their message: %s",
    (message) => {
      expect(() =>
        normalizeInteractionRequest({
          threadId: "thread-test",
          rendererId: "form",
          title: "Form",
          payload: {
            get value(): string {
              throw new Error(message);
            },
          },
        }),
      ).toThrow(new Error("ui.requestInput payload must be JSON-serializable"));
    },
  );

  it("accepts exactly 64 KiB of JSON and rejects larger UTF-8 payloads", () => {
    const request = {
      threadId: "thread-test",
      rendererId: "form",
      title: "Form",
      payload: "a".repeat(65_534),
    };

    expect(normalizeInteractionRequest(request).payload).toBe(request.payload);
    expect(() =>
      normalizeInteractionRequest({
        ...request,
        payload: `${request.payload}a`,
      }),
    ).toThrow(new Error("ui.requestInput payload exceeds 64 KiB"));
    expect(() =>
      normalizeInteractionRequest({
        ...request,
        payload: "\u20ac".repeat(21_845),
      }),
    ).toThrow(new Error("ui.requestInput payload exceeds 64 KiB"));
  });
});
