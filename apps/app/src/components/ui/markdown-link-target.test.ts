import { describe, expect, it } from "vitest";
import type { MarkdownLocalFileLinkRouting } from "./markdown-link-routing.js";
import { resolveMarkdownLinkTarget } from "./markdown-link-target.js";

const routing: MarkdownLocalFileLinkRouting = {
  absoluteLinks: { kind: "trusted-host" },
  hostId: null,
  onOpenLink: () => true,
  relativeLinks: { baseDir: "/workspace/src", rootPath: "/workspace" },
};

function kindOf(href: string) {
  return resolveMarkdownLinkTarget({
    currentOrigin: "https://bb.test",
    href,
    localFileRouting: routing,
  });
}

function kindWithoutRouting(href: string) {
  return resolveMarkdownLinkTarget({
    currentOrigin: "https://bb.test",
    href,
    localFileRouting: undefined,
  });
}

describe("resolveMarkdownLinkTarget", () => {
  it("keeps fragments and app routes ahead of the shared classification", () => {
    expect(kindOf("#intro")).toEqual({ kind: "fragment", id: "intro" });
    expect(kindOf("https://bb.test/threads/thr_23456789ab")).toEqual({
      kind: "app-route",
    });
  });

  it("opens shared-rule files through the host routing", () => {
    expect(kindOf("./lib/")).toMatchObject({
      kind: "local-file",
      link: { path: "/workspace/src/lib" },
    });
    expect(kindOf("cursor://file/workspace/a.ts:3")).toMatchObject({
      kind: "local-file",
      link: { path: "/workspace/a.ts", openTargetId: "cursor" },
    });
  });

  it("opens other application URLs and leaves unroutable files as URLs", () => {
    expect(kindOf("zoommtg://zoom.us/join")).toEqual({
      kind: "application-url",
      href: "zoommtg://zoom.us/join",
    });
    expect(kindWithoutRouting("cursor://file/workspace/a.ts")).toEqual({
      kind: "url",
      href: "cursor://file/workspace/a.ts",
    });
    expect(kindOf("../../../outside.ts")).toEqual({
      kind: "url",
      href: "../../../outside.ts",
    });
  });

  it("treats web URLs and links that are not files as URLs", () => {
    expect(kindOf("https://example.com/a.ts")).toEqual({
      kind: "url",
      href: "https://example.com/a.ts",
    });
    expect(kindOf("%20a.ts")).toEqual({ kind: "url", href: "%20a.ts" });
  });

  it("reads ~/ links, with or without a machine, as files in a home directory", () => {
    expect(kindOf("~/notes/todo.md:12")).toEqual({
      kind: "home-file",
      home: { homeRelativePath: "notes/todo.md:12", machine: null },
    });
    expect(kindOf("M4:~/.claude/CLAUDE.md")).toEqual({
      kind: "home-file",
      home: { homeRelativePath: ".claude/CLAUDE.md", machine: "M4" },
    });
    expect(kindWithoutRouting("~/notes/todo.md")).toEqual({
      kind: "url",
      href: "~/notes/todo.md",
    });
    expect(kindOf("~user/notes.md")).toEqual({
      kind: "url",
      href: "~user/notes.md",
    });
    expect(kindOf("~/notes/")).toEqual({ kind: "url", href: "~/notes/" });
  });

  it("opens machine-prefixed absolute links as files on that machine", () => {
    expect(kindOf("M4:/repo/a.ts:3")).toEqual({
      kind: "local-file",
      link: {
        path: "/repo/a.ts",
        lineRange: { startLineNumber: 3, endLineNumber: 3 },
        machine: "M4",
        openTargetId: null,
      },
    });
  });
});
