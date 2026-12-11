import { describe, expect, it } from "vitest";
import {
  normalizePluginSourceTools,
  PLUGIN_AGENT_SOURCE_NAMESPACE_DESCRIPTION_MAX_CHARS,
} from "./host-policy.js";

const schema = { type: "object", properties: {} };

describe("a tool source's listing", () => {
  it("sorts namespaces by name and tools by namespace, then name, so any order gives the same listing", () => {
    const namespaces = [
      { name: "notes", description: "Notes." },
      { name: "docs", description: "Docs." },
    ];
    const tools = [
      {
        name: "notes__b",
        description: "B.",
        inputSchema: schema,
        namespace: "notes",
      },
      { name: "loose", description: "No namespace.", inputSchema: schema },
      {
        name: "docs__z",
        description: "Z.",
        inputSchema: schema,
        namespace: "docs",
      },
      {
        name: "notes__a",
        description: "A.",
        inputSchema: schema,
        namespace: "notes",
      },
      {
        name: "docs__a",
        description: "A.",
        inputSchema: schema,
        namespace: "docs",
      },
    ];
    const one = normalizePluginSourceTools({ tools, namespaces });
    const other = normalizePluginSourceTools({
      tools: [...tools].reverse(),
      namespaces: [...namespaces].reverse(),
    });
    expect(JSON.stringify(other)).toBe(JSON.stringify(one));
    expect(one.namespaces.map((namespace) => namespace.name)).toEqual([
      "docs",
      "notes",
    ]);
    expect(one.tools.map((tool) => tool.name)).toEqual([
      "loose",
      "docs__a",
      "docs__z",
      "notes__a",
      "notes__b",
    ]);
    expect(one.problems).toEqual([]);
  });

  it("keeps a namespace with no tools", () => {
    expect(
      normalizePluginSourceTools({
        tools: [],
        namespaces: [{ name: "docs", description: "Docs." }],
      }),
    ).toEqual({
      tools: [],
      namespaces: [{ name: "docs", description: "Docs." }],
      problems: [],
    });
  });

  it("cuts a long namespace description to one line of 120 characters, the same way every time", () => {
    const description = "Tools of the MCP connection " + "x".repeat(200);
    const listing = {
      tools: [],
      namespaces: [{ name: "docs", description: "  " + description + "\n" }],
    };
    const first = normalizePluginSourceTools(listing).namespaces[0];
    expect(first?.description).toHaveLength(
      PLUGIN_AGENT_SOURCE_NAMESPACE_DESCRIPTION_MAX_CHARS,
    );
    expect(first?.description.endsWith("…")).toBe(true);
    expect(normalizePluginSourceTools(listing).namespaces[0]).toEqual(first);
    expect(
      normalizePluginSourceTools({
        tools: [],
        namespaces: [{ name: "docs", description: "Two\n  lines." }],
      }).namespaces[0]?.description,
    ).toBe("Two lines.");
  });

  it("leaves out bb's own namespace, a repeated namespace and a tool naming a namespace that is not listed", () => {
    const result = normalizePluginSourceTools({
      namespaces: [
        { name: "plugins", description: "Ours." },
        { name: "docs", description: "Docs." },
        { name: "docs", description: "Again." },
      ],
      tools: [
        {
          name: "docs__echo",
          description: "Echo.",
          inputSchema: schema,
          namespace: "docs",
        },
        {
          name: "lost",
          description: "Lost.",
          inputSchema: schema,
          namespace: "nowhere",
        },
        {
          name: "theirs",
          description: "Theirs.",
          inputSchema: schema,
          namespace: "plugins",
        },
      ],
    });
    expect(result.namespaces).toEqual([{ name: "docs", description: "Docs." }]);
    expect(result.tools.map((tool) => tool.name)).toEqual(["docs__echo"]);
    expect(result.problems).toEqual([
      expect.stringContaining('namespaces[0].name "plugins"'),
      expect.stringContaining('namespaces[2].name "docs" is listed twice'),
      expect.stringContaining("tools[1].namespace"),
      expect.stringContaining("tools[2].namespace"),
    ]);
  });

  it("refuses a listing that is not { tools, namespaces? } or is too long", () => {
    expect(normalizePluginSourceTools(null)).toEqual({
      tools: [],
      namespaces: [],
      problems: [],
    });
    expect(() => normalizePluginSourceTools([])).toThrow("must return { tools");
    expect(() =>
      normalizePluginSourceTools({
        tools: Array.from({ length: 129 }, (_, index) => ({
          name: "t" + String(index),
          description: "T.",
          inputSchema: schema,
        })),
      }),
    ).toThrow("128-tool limit");
    expect(() =>
      normalizePluginSourceTools({
        tools: [],
        namespaces: Array.from({ length: 129 }, (_, index) => ({
          name: "n" + String(index),
          description: "N.",
        })),
      }),
    ).toThrow("128-namespace limit");
  });
});
