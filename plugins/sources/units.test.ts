import { describe, expect, it } from "vitest";
import type { SourceKind, ThreadSource } from "./contract.js";
import { bindFile, fileTargetOf } from "./file-binding.js";
import { refsInEvent, refsInText } from "./references.js";
import { sourceTitle } from "./titles.js";
import { isPublicHostname, siteIconUrl } from "./ui/display.js";
import {
  predictAdd,
  predictMovePinned,
  predictRemove,
  predictSetPinned,
} from "./ui/optimistic.js";
import {
  isVisible,
  parseDomainList,
  parseFileExtensions,
  type VisibilitySettings,
} from "./visibility.js";

const defaults: VisibilitySettings = {
  autoAddDomains: [],
  autoAddFileExtensions: [],
  autoAddWebLinks: true,
  autoAddFileLinks: true,
};

describe("refsInText", () => {
  it("reads links, images and inline-code paths the way chat does", () => {
    expect(
      refsInText(
        "[Spec](https://example.com/spec) ![shot](/r/a.png) `src/app.ts:12` https://pr.dev/1. [m](mailto:a@b.c)",
        "agent",
      ),
    ).toEqual([
      {
        type: "link",
        target: "https://example.com/spec",
        hostId: null,
        folder: false,
        title: "Spec",
        kind: "agent",
      },
      {
        type: "file",
        target: "/r/a.png",
        hostId: null,
        folder: false,
        title: "shot",
        kind: "agent",
      },
      {
        type: "file",
        target: "src/app.ts",
        hostId: null,
        folder: false,
        title: null,
        kind: "agent",
      },
      {
        type: "link",
        target: "https://pr.dev/1",
        hostId: null,
        folder: false,
        title: null,
        kind: "agent",
      },
    ]);
  });

  it("keeps the first title and one entry per target", () => {
    expect(
      refsInText("https://a.dev then [A](https://a.dev)", "message"),
    ).toEqual([
      {
        type: "link",
        target: "https://a.dev/",
        hostId: null,
        folder: false,
        title: "A",
        kind: "message",
      },
    ]);
  });

  it("folds macOS /private aliases into the paths people use", () => {
    expect(refsInText("[log](/private/tmp/x.md)", "agent")[0]?.target).toBe(
      "/tmp/x.md",
    );
  });
});

describe("refsInEvent", () => {
  it("reads a turn's text, prompt mentions and attachments", () => {
    const text = "see @file and https://a.dev";
    const refs = refsInEvent({
      type: "client/turn/requested",
      data: {
        input: [
          {
            type: "text",
            text,
            mentions: [
              {
                start: 4,
                end: 9,
                resource: {
                  kind: "path",
                  source: "workspace",
                  entryKind: "file",
                  path: "/r/notes.md",
                  label: "notes.md",
                },
              },
            ],
          },
          { type: "localFile", path: "/r/spec.pdf", hostId: "host_a" },
        ],
      },
    } as never);
    expect(refs.map((ref) => [ref.type, ref.target, ref.hostId])).toEqual([
      ["file", "/r/notes.md", null],
      ["link", "https://a.dev/", null],
      ["file", "/r/spec.pdf", "host_a"],
    ]);
  });

  it("keeps folder links chat makes clickable and skips folder mentions it does not", () => {
    const text = "@docs and [the docs](docs/) and [abs](/r/docs/)";
    const refs = refsInEvent({
      type: "client/turn/requested",
      data: {
        input: [
          {
            type: "text",
            text,
            mentions: [
              {
                start: 0,
                end: 5,
                resource: {
                  kind: "path",
                  source: "workspace",
                  entryKind: "directory",
                  path: "/r/docs",
                  label: "docs",
                },
              },
            ],
          },
        ],
      },
    } as never);
    expect(refs.map((ref) => [ref.type, ref.target, ref.folder])).toEqual([
      ["file", "docs", true],
    ]);
  });

  it("reads fetches, search results, tool URLs, reads and edits, but not its own save tool", () => {
    const item = (value: unknown) =>
      refsInEvent({
        type: "item/completed",
        data: { item: value },
      } as never).map((ref) => [ref.kind, ref.target]);
    expect(item({ type: "webFetch", url: "https://f.dev" })).toEqual([
      ["fetched", "https://f.dev/"],
    ]);
    expect(
      item({ type: "webSearch", resultText: "https://s.dev `a.md`" }),
    ).toEqual([["search", "https://s.dev/"]]);
    expect(
      item({
        type: "toolCall",
        tool: "open",
        arguments: { url: "https://t.dev", nested: ["https://u.dev", "x"] },
      }),
    ).toEqual([
      ["tool", "https://t.dev/"],
      ["tool", "https://u.dev/"],
    ]);
    expect(
      item({
        type: "toolCall",
        tool: "save_sources",
        arguments: { url: "https://t.dev" },
      }),
    ).toEqual([]);
    expect(
      item({
        type: "fileChange",
        changes: [{ path: "/r/a.ts", movePath: "/r/b.ts" }],
      }),
    ).toEqual([["edited", "/r/b.ts"]]);
    expect(item({ type: "fileRead", path: "/r/c.ts" })).toEqual([
      ["read", "/r/c.ts"],
    ]);
  });
});

describe("sourceTitle", () => {
  it("drops labels that only repeat the target", () => {
    expect(sourceTitle("https://a.dev", "link", "https://a.dev/")).toBeNull();
    expect(sourceTitle("plan.md", "file", "/r/docs/plan.md")).toBeNull();
    expect(sourceTitle("docs/plan.md:12", "file", "/r/docs/plan.md")).toBe(
      null,
    );
    expect(sourceTitle("**the plan**", "file", "/r/docs/plan.md")).toBe(
      "the plan",
    );
    expect(sourceTitle(null, "link", "https://a.dev/")).toBeNull();
  });
});

describe("bindFile", () => {
  const environment = { id: "env_1", hostId: "host_a", path: "/work/repo" };

  it("binds to the environment's machine and its workspace", () => {
    const binding = bindFile("src/a.ts", null, {
      environment,
      primaryHostId: null,
    });
    expect(binding).toEqual({
      hostId: "host_a",
      path: "/work/repo/src/a.ts",
      workspace: { environmentId: "env_1", path: "src/a.ts" },
    });
    expect(binding === null ? null : fileTargetOf(binding)).toEqual({
      kind: "workspace",
      environmentId: "env_1",
      path: "src/a.ts",
    });
    expect(
      bindFile("/tmp/x.md", null, { environment, primaryHostId: null }),
    ).toEqual({ hostId: "host_a", path: "/tmp/x.md", workspace: null });
  });

  it("uses a named machine outside the workspace", () => {
    expect(
      bindFile("/work/repo/a.md", "host_b", {
        environment,
        primaryHostId: null,
      }),
    ).toEqual({ hostId: "host_b", path: "/work/repo/a.md", workspace: null });
  });

  it("puts a hostless thread's absolute paths on the primary machine", () => {
    const context = { environment: null, primaryHostId: "host_p" };
    expect(bindFile("/r/a.md", null, context)).toEqual({
      hostId: "host_p",
      path: "/r/a.md",
      workspace: null,
    });
    expect(bindFile("a.md", null, context)).toBeNull();
    expect(
      bindFile("/r/a.md", null, { environment: null, primaryHostId: null }),
    ).toBeNull();
  });
});

describe("parseFileExtensions", () => {
  it("accepts extensions with or without dots and wildcards", () => {
    expect(parseFileExtensions("md\n*.PNG, .jpg\n\nnot/valid")).toEqual([
      "md",
      "png",
      "jpg",
    ]);
  });
});

describe("parseDomainList", () => {
  it("accepts domains, wildcards and pasted URLs on lines or commas", () => {
    expect(
      parseDomainList(
        "github.com\n*.linear.app, https://docs.bb.dev/guide\n\n",
      ),
    ).toEqual(["github.com", "linear.app", "docs.bb.dev"]);
  });
});

describe("isVisible", () => {
  const link = (target: string, kinds: SourceKind[] = ["agent"]) => ({
    type: "link" as const,
    target,
    kinds,
    pinned: false,
    folder: false,
    exists: null,
  });
  const file = (
    target: string,
    kinds: SourceKind[] = ["agent"],
    exists: boolean | null = true,
    folder = false,
  ) => ({
    type: "file" as const,
    target,
    kinds,
    pinned: false,
    folder,
    exists,
  });

  it("auto adds files only with the listed extensions", () => {
    const settings = { ...defaults, autoAddFileExtensions: ["md", "png"] };
    expect(isVisible(file("/r/README.md"), settings)).toBe(true);
    expect(isVisible(file("/r/a.PNG"), settings)).toBe(true);
    expect(isVisible(file("/r/app.ts"), settings)).toBe(false);
    expect(isVisible(file("/r/Makefile"), settings)).toBe(false);
    expect(isVisible(file("/r/app.ts", ["saved"]), settings)).toBe(true);
    expect(isVisible(file("/r/docs", ["agent"], true, true), settings)).toBe(
      true,
    );
  });

  it("hides auto-found files that were missing, not ones it could not check", () => {
    expect(isVisible(file("/r/a.md", ["agent"], false), defaults)).toBe(false);
    expect(isVisible(file("/r/a.md", ["agent"], null), defaults)).toBe(true);
    expect(isVisible(file("/r/a.md", ["added"], false), defaults)).toBe(true);
  });

  it("limits links to auto add domains and their subdomains", () => {
    const settings = { ...defaults, autoAddDomains: ["github.com"] };
    expect(isVisible(link("https://github.com/x"), settings)).toBe(true);
    expect(isVisible(link("https://gist.github.com/x"), settings)).toBe(true);
    expect(isVisible(link("https://notgithub.com/x"), settings)).toBe(false);
    expect(
      isVisible(link("https://notgithub.com/x", ["added"]), settings),
    ).toBe(true);
    expect(
      isVisible({ ...link("https://notgithub.com/x"), pinned: true }, settings),
    ).toBe(true);
  });

  it("auto adds only links in messages and replies", () => {
    for (const kind of ["search", "fetched", "tool"] as const) {
      expect(isVisible(link("https://a.dev", [kind]), defaults)).toBe(false);
    }
    expect(
      isVisible(link("https://a.dev", ["fetched", "agent"]), defaults),
    ).toBe(true);
    expect(isVisible(link("https://a.dev", ["message"]), defaults)).toBe(true);
  });

  it("auto adds linked or attached files, never ones only read or edited", () => {
    expect(isVisible(file("/r.ts", ["read", "edited"]), defaults)).toBe(false);
    expect(isVisible(file("/r.ts", ["agent", "read"]), defaults)).toBe(true);
    expect(
      isVisible(file("/r.ts", ["agent"]), {
        ...defaults,
        autoAddFileLinks: false,
      }),
    ).toBe(false);
  });
});

const base = {
  title: null,
  kinds: ["agent" as const],
  mentions: 1,
  pinned: false,
  firstSeenAt: 1,
  lastSeenAt: 1,
  chosenAt: null,
};

function link(url: string, overrides: Partial<ThreadSource> = {}) {
  return {
    ...base,
    type: "link",
    url,
    host: new URL(url).host,
    ...overrides,
  } as ThreadSource;
}

function ref(target: string, hostId: string | null = null) {
  return { target, hostId };
}

function urls(sources: readonly ThreadSource[]): string[] {
  return sources.map((source) =>
    source.type === "link" ? source.url : source.path,
  );
}

describe("optimistic predictions", () => {
  const a = link("https://a.dev/", { pinned: true });
  const b = link("https://b.dev/", { pinned: true });
  const c = link("https://c.dev/", { firstSeenAt: 30 });
  const d = link("https://d.dev/", { firstSeenAt: 20 });
  const sources = [a, b, c, d];

  it("adds a new or existing link at the top of the unpinned sources", () => {
    expect(
      urls(
        predictAdd(sources, {
          target: " https://e.dev ",
          title: "E",
          hostId: null,
          pinned: false,
        }),
      ),
    ).toEqual([
      "https://a.dev/",
      "https://b.dev/",
      "https://e.dev/",
      "https://c.dev/",
      "https://d.dev/",
    ]);
    const moved = predictAdd(sources, {
      target: "https://d.dev",
      title: null,
      hostId: null,
      pinned: false,
    });
    expect(urls(moved)).toEqual([
      "https://a.dev/",
      "https://b.dev/",
      "https://d.dev/",
      "https://c.dev/",
    ]);
    expect(moved[2]?.kinds).toEqual(["agent", "added"]);
    expect(
      urls(
        predictAdd(sources, {
          target: "https://e.dev",
          title: null,
          hostId: null,
          pinned: true,
        }),
      )[0],
    ).toBe("https://e.dev/");
  });

  it("removes, pins on top, and unpins back into time order", () => {
    expect(urls(predictRemove(sources, ref("https://b.dev/")))).toEqual([
      "https://a.dev/",
      "https://c.dev/",
      "https://d.dev/",
    ]);
    expect(
      urls(predictSetPinned(sources, ref("https://d.dev/"), true)),
    ).toEqual([
      "https://d.dev/",
      "https://a.dev/",
      "https://b.dev/",
      "https://c.dev/",
    ]);
    const unpinned = predictSetPinned(
      [a, link("https://b.dev/", { pinned: true, firstSeenAt: 25 }), c, d],
      ref("https://b.dev/"),
      false,
    );
    expect(urls(unpinned)).toEqual([
      "https://a.dev/",
      "https://c.dev/",
      "https://b.dev/",
      "https://d.dev/",
    ]);
  });

  it("moves a pinned source before another or to the end of the pins", () => {
    const pins = [a, b, link("https://p.dev/", { pinned: true }), c];
    expect(urls(predictMovePinned(pins, ref("https://a.dev/"), null))).toEqual([
      "https://b.dev/",
      "https://p.dev/",
      "https://a.dev/",
      "https://c.dev/",
    ]);
    expect(
      urls(
        predictMovePinned(pins, ref("https://p.dev/"), ref("https://a.dev/")),
      ),
    ).toEqual([
      "https://p.dev/",
      "https://a.dev/",
      "https://b.dev/",
      "https://c.dev/",
    ]);
    expect(urls(predictMovePinned(pins, ref("https://c.dev/"), null))).toEqual(
      urls(pins),
    );
  });
});

describe("site icons", () => {
  it("only asks Google for public hosts", () => {
    expect(isPublicHostname("github.com")).toBe(true);
    expect(isPublicHostname("localhost")).toBe(false);
    expect(isPublicHostname("192.168.1.4")).toBe(false);
    expect(isPublicHostname("printer.local")).toBe(false);
    expect(isPublicHostname("ymichael--24550.getbb.app")).toBe(false);
    expect(isPublicHostname("box.tail1234.ts.net")).toBe(false);
  });

  it("builds a Google favicon URL for links only", () => {
    expect(siteIconUrl(link("https://www.github.com/x"))).toBe(
      "https://www.google.com/s2/favicons?domain=www.github.com&sz=32",
    );
    expect(
      siteIconUrl({
        ...base,
        type: "file",
        path: "/a.ts",
        hostId: "host_a",
        folder: false,
        exists: true,
        fileTarget: { kind: "host", hostId: "host_a", path: "/a.ts" },
      }),
    ).toBeNull();
  });
});
