import { describe, expect, it } from "vitest";
import {
  promptToAgentResult,
  rankTools,
  readToAgentResult,
  toAgentResult,
} from "./agent-tools.js";
import type { ToolSummary } from "./service.js";

function tool(name: string, description: string): ToolSummary {
  return {
    name,
    tool: name.split("__")[1] ?? name,
    connection: name.split("__")[0] ?? "",
    enabled: true,
    title: null,
    description,
    inputSchema: { type: "object" },
  };
}

const tools = [
  tool("linear__create_issue", "Create an issue in a team."),
  tool("linear__list_issues", "List issues, newest first."),
  tool("docs__search", "Search the documentation for an issue or topic."),
  tool("docs__fetch_page", "Fetch one page."),
];

describe("searching tools", () => {
  it("matches normalized non-ASCII words without returning unrelated tools", () => {
    const translated = [
      ...tools,
      tool("notes__list", "Список заметок"),
      tool("cafe", "café"),
    ];
    expect(rankTools(translated, "ЗАМЕТКИ")).toEqual([]);
    expect(rankTools(translated, "ЗАМЕТ")).toEqual([translated[4]]);
    expect(rankTools(translated, "cafe\u0301")).toEqual([translated[5]]);
  });

  it("puts a tool whose name matches before one that only mentions the word", () => {
    expect(rankTools(tools, "create issue").map((entry) => entry.name)).toEqual(
      ["linear__create_issue", "linear__list_issues", "docs__search"],
    );
  });

  it("returns every tool for an empty query and none for words nothing has", () => {
    expect(rankTools(tools, " ")).toHaveLength(4);
    expect(rankTools(tools, "kubernetes")).toEqual([]);
  });
});

describe("a tool result for an agent", () => {
  it("keeps text and images, and names what it cannot carry", () => {
    expect(
      toAgentResult({
        content: [
          { type: "text", text: "done" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "audio", data: "AAAA", mimeType: "audio/wav" },
          { type: "resource_link", uri: "file:///a.txt", name: "a.txt" },
          { type: "resource", resource: { uri: "file:///b.txt", text: "bee" } },
        ],
      }),
    ).toEqual({
      content: [
        { type: "text", text: "done" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        {
          type: "text",
          text: "[audio content, which bb cannot show to an agent yet]",
        },
        { type: "text", text: "[resource file:///a.txt (a.txt)]" },
        { type: "text", text: "bee" },
      ],
    });
  });

  it("marks an error, falls back to structured content, and cuts very long text", () => {
    expect(
      toAgentResult({ content: [{ type: "text", text: "no" }], isError: true }),
    ).toMatchObject({ isError: true });
    expect(
      toAgentResult({ content: [], structuredContent: { total: 3 } }),
    ).toEqual({ content: [{ type: "text", text: '{\n  "total": 3\n}' }] });
    const long = toAgentResult({
      content: [{ type: "text", text: "x".repeat(70_000) }],
    });
    expect(JSON.stringify(long)).toContain("[cut: 10000 more characters]");
  });
});

describe("a resource or prompt for an agent", () => {
  it("keeps text and images of a read, and names binary content it cannot carry", () => {
    expect(
      readToAgentResult({
        contents: [
          { uri: "a+file:///a.txt", text: "alpha" },
          { uri: "a+file:///b.png", mimeType: "image/png", blob: "AAAA" },
          { uri: "a+file:///c.bin", blob: "AAAAAAAA" },
        ],
      }),
    ).toEqual({
      content: [
        { type: "text", text: "alpha" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        {
          type: "text",
          text: "[application/octet-stream content of a+file:///c.bin, about 6 bytes, which bb cannot show to an agent]",
        },
      ],
    });
    expect(readToAgentResult({ contents: [] })).toEqual({
      content: [{ type: "text", text: "(no content)" }],
    });
  });

  it("says who speaks each message of a prompt", () => {
    expect(
      promptToAgentResult({
        description: "Triage",
        messages: [
          { role: "user", content: { type: "text", text: "Look at it." } },
          {
            role: "assistant",
            content: {
              type: "resource",
              resource: { uri: "s+file:///log", text: "the log" },
            },
          },
        ],
      }),
    ).toEqual({
      content: [
        { type: "text", text: "Triage" },
        { type: "text", text: "user: Look at it." },
        { type: "text", text: "assistant: the log" },
      ],
    });
  });
});
