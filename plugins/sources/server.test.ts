import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import {
  AUTO_ADD_DOMAINS_SETTING,
  AUTO_ADD_FILE_EXTENSIONS_SETTING,
  AUTO_ADD_FILE_LINKS_SETTING,
  AUTO_ADD_WEB_LINKS_SETTING,
  SAVE_SOURCES_TOOL,
  sourceTarget,
  threadSourcesTag,
  type ThreadSource,
} from "./contract.js";
import plugin from "./server.js";

interface FakeEvent {
  seq: number;
  type: string;
  data: unknown;
  createdAt: number;
}

function itemEvent(seq: number, item: unknown): FakeEvent {
  return { seq, type: "item/completed", data: { item }, createdAt: seq * 1000 };
}

function agentReply(seq: number, text: string): FakeEvent {
  return itemEvent(seq, { type: "agentMessage", id: "m" + seq, text });
}

function userMessage(seq: number, text: string): FakeEvent {
  return turnRequest(seq, [{ type: "text", text, mentions: [] }]);
}

function turnRequest(seq: number, input: unknown[]): FakeEvent {
  return {
    seq,
    type: "client/turn/requested",
    data: { input },
    createdAt: seq * 1000,
  };
}

interface SetupOptions {
  createdAt?: number;
  hostless?: boolean;
  missing?: readonly string[];
}

function setup(events: FakeEvent[], options: SetupOptions = {}) {
  const reads: unknown[] = [];
  const checks: { hostId: string; paths: string[] }[] = [];
  const missing = new Set(options.missing ?? []);
  const createdAt = options.createdAt ?? Number.MAX_SAFE_INTEGER;
  const host = createFakePluginHost({
    pluginId: "bb--sources",
    sdk: {
      threads: {
        get: async () => ({
          id: "thr_1",
          environmentId: options.hostless === true ? null : "env_1",
          createdAt,
        }),
        events: {
          list: async (args: {
            afterSeq?: number | string;
            order?: "asc" | "desc";
            limit?: number | string;
            types?: readonly string[];
          }) => {
            reads.push(args);
            const after = Number(args.afterSeq ?? 0);
            const matching = events.filter(
              (event) =>
                event.seq > after &&
                (args.types === undefined || args.types.includes(event.type)),
            );
            const ordered =
              args.order === "desc" ? [...matching].reverse() : matching;
            return ordered.slice(0, Number(args.limit ?? 100));
          },
        },
      },
      environments: {
        get: async () => ({
          id: "env_1",
          hostId: "host_env",
          path: "/work/repo",
        }),
      },
      system: {
        config: async () => ({ primaryHostId: "host_primary" }),
      },
      hosts: {
        pathsExist: async (args: { hostId: string; paths: string[] }) => {
          checks.push({ hostId: args.hostId, paths: [...args.paths] });
          return {
            existence: Object.fromEntries(
              args.paths.map((path) => [path, !missing.has(path)]),
            ),
          };
        },
      },
    },
  });
  plugin(host.bb);
  return { ...host, events, reads, checks, missing };
}

async function list(
  harness: ReturnType<typeof setup>["harness"],
): Promise<ThreadSource[]> {
  const result = (await harness.callRpc("list", { threadId: "thr_1" })) as {
    sources: ThreadSource[];
  };
  return result.sources;
}

async function targets(
  harness: ReturnType<typeof setup>["harness"],
): Promise<string[]> {
  return (await list(harness)).map(sourceTarget);
}

function addInput(target: string, title: string | null = null) {
  return { threadId: "thr_1", target, title, hostId: null, pinned: false };
}

describe("sources server", () => {
  it("lists links newest first and merges repeat mentions", async () => {
    const { harness } = setup([
      userMessage(1, "start from https://example.com/spec"),
      agentReply(
        2,
        "Read [the spec](https://example.com/spec), then https://other.dev.",
      ),
    ]);
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        url: "https://other.dev/",
        kinds: ["agent"],
        mentions: 1,
      }),
      expect.objectContaining({
        type: "link",
        url: "https://example.com/spec",
        host: "example.com",
        title: "the spec",
        kinds: ["message", "agent"],
        mentions: 2,
      }),
    ]);
  });

  it("finds links as chat does: localhost too, nothing in code blocks", async () => {
    const { harness } = setup([
      agentReply(
        1,
        "Running at http://localhost:5173/app.\n\n```\nhttps://in-code.dev\n```\n\n> quoted https://quoted.dev",
      ),
    ]);
    expect(await targets(harness)).toEqual([
      "http://localhost:5173/app",
      "https://quoted.dev/",
    ]);
  });

  it("reads only new events after its cursor and invalidates on change", async () => {
    const { harness, events, reads } = setup([userMessage(1, "https://a.dev")]);
    await list(harness);
    events.push(agentReply(2, "and https://b.dev"));
    await harness.emitThreadEvent("experimental_thread.events", {
      thread: { id: "thr_1" },
      sequence: 2,
    } as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads.at(-1)).toMatchObject({ afterSeq: 1 });
    expect(harness.experimental_rpcInvalidations).toContainEqual([
      threadSourcesTag("thr_1"),
    ]);
    expect(await targets(harness)).toEqual([
      "https://b.dev/",
      "https://a.dev/",
    ]);
  });

  it("folds a burst of thread events into one catch-up", async () => {
    const { harness, events, reads } = setup([userMessage(1, "https://a.dev")]);
    await list(harness);
    const before = reads.length;
    for (let seq = 2; seq <= 21; seq++) {
      events.push(agentReply(seq, "https://n" + seq + ".dev"));
      void harness.emitThreadEvent("experimental_thread.events", {
        thread: { id: "thr_1" },
        sequence: seq,
      } as never);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads.length - before).toBeLessThanOrEqual(2);
    expect(await targets(harness)).toHaveLength(21);
  });

  it("merges a localhost link added from the menu with the one found in chat", async () => {
    const { harness } = setup([
      agentReply(1, "Running at http://localhost:5173/app"),
    ]);
    await harness.callRpc("add", addInput("http://localhost:5173/app"));
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        url: "http://localhost:5173/app",
        kinds: ["agent", "added"],
      }),
    ]);
  });

  it("keeps a removed link removed when it is mentioned again", async () => {
    const { harness, events } = setup([userMessage(1, "https://a.dev")]);
    await harness.callRpc("remove", {
      threadId: "thr_1",
      target: "https://a.dev",
      hostId: null,
    });
    events.push(agentReply(2, "again https://a.dev"));
    expect(await targets(harness)).toEqual([]);
    await harness.callRpc("add", addInput("https://a.dev", "A"));
    expect(await list(harness)).toMatchObject([
      {
        url: "https://a.dev/",
        title: "A",
        kinds: ["message", "agent", "added"],
      },
    ]);
  });

  it("puts new pins on top and keeps the order you drag them into", async () => {
    const { harness } = setup([
      userMessage(1, "https://a.dev https://b.dev https://c.dev https://d.dev"),
    ]);
    for (const target of ["https://a.dev", "https://b.dev", "https://c.dev"]) {
      await harness.callRpc("setPinned", {
        threadId: "thr_1",
        target,
        hostId: null,
        pinned: true,
      });
    }
    expect(await targets(harness)).toEqual([
      "https://c.dev/",
      "https://b.dev/",
      "https://a.dev/",
      "https://d.dev/",
    ]);
    await harness.callRpc("movePinned", {
      threadId: "thr_1",
      target: "https://c.dev",
      hostId: null,
      before: null,
    });
    expect(await targets(harness)).toEqual([
      "https://b.dev/",
      "https://a.dev/",
      "https://c.dev/",
      "https://d.dev/",
    ]);
    await harness.callRpc("movePinned", {
      threadId: "thr_1",
      target: "https://a.dev",
      hostId: null,
      before: { target: "https://b.dev", hostId: null },
    });
    await harness.callRpc("setPinned", {
      threadId: "thr_1",
      target: "https://b.dev",
      hostId: null,
      pinned: false,
    });
    await harness.callRpc("setPinned", {
      threadId: "thr_1",
      target: "https://d.dev",
      hostId: null,
      pinned: true,
    });
    expect(await targets(harness)).toEqual([
      "https://d.dev/",
      "https://a.dev/",
      "https://c.dev/",
      "https://b.dev/",
    ]);
    await expect(
      harness.callRpc("movePinned", {
        threadId: "thr_1",
        target: "https://b.dev",
        hostId: null,
        before: null,
      }),
    ).rejects.toThrow("Not a pinned source");
  });

  it("puts a source you add or the agent saves at the top, even if it was seen before", async () => {
    const { harness } = setup([
      userMessage(1, "https://old.dev"),
      userMessage(2, "https://mid.dev"),
      userMessage(3, "https://new.dev"),
    ]);
    expect(await targets(harness)).toEqual([
      "https://new.dev/",
      "https://mid.dev/",
      "https://old.dev/",
    ]);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await harness.callRpc("add", addInput("https://old.dev"));
    now.mockReturnValue(2_000_000);
    expect(await list(harness)).toEqual([
      expect.objectContaining({ url: "https://old.dev/", chosenAt: 1_000_000 }),
      expect.objectContaining({ url: "https://new.dev/", chosenAt: null }),
      expect.objectContaining({ url: "https://mid.dev/" }),
    ]);
    await harness.callAgentTool(
      SAVE_SOURCES_TOOL,
      { sources: [{ target: "https://mid.dev" }] },
      { threadId: "thr_1" },
    );
    expect(await targets(harness)).toEqual([
      "https://mid.dev/",
      "https://old.dev/",
      "https://new.dev/",
    ]);
    now.mockRestore();
  });

  it("adds and pins in one call", async () => {
    const { harness } = setup([userMessage(1, "https://a.dev https://b.dev")]);
    await harness.callRpc("setPinned", {
      threadId: "thr_1",
      target: "https://a.dev",
      hostId: null,
      pinned: true,
    });
    await harness.callRpc("add", {
      ...addInput("https://c.dev"),
      pinned: true,
    });
    expect(await list(harness)).toEqual([
      expect.objectContaining({ url: "https://c.dev/", pinned: true }),
      expect.objectContaining({ url: "https://a.dev/", pinned: true }),
      expect.objectContaining({ url: "https://b.dev/", pinned: false }),
    ]);
  });

  it("binds files to the environment's machine and opens workspace files in the workspace", async () => {
    const { harness } = setup([
      agentReply(
        1,
        "Wrote [the report](/work/repo/REPORT.md), see `docs/plan.md:12` and [notes](/tmp/notes.md).",
      ),
    ]);
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        type: "file",
        path: "/work/repo/REPORT.md",
        hostId: "host_env",
        title: "the report",
        exists: true,
        fileTarget: {
          kind: "workspace",
          environmentId: "env_1",
          path: "REPORT.md",
        },
      }),
      expect.objectContaining({
        path: "/work/repo/docs/plan.md",
        title: null,
        fileTarget: {
          kind: "workspace",
          environmentId: "env_1",
          path: "docs/plan.md",
        },
      }),
      expect.objectContaining({
        path: "/tmp/notes.md",
        title: "notes",
        fileTarget: { kind: "host", hostId: "host_env", path: "/tmp/notes.md" },
      }),
    ]);
  });

  it("binds a hostless thread's files to the server's primary machine", async () => {
    const { harness, checks } = setup(
      [
        agentReply(
          1,
          "Report: [REPORT.md](/Users/me/.bb/thread-storage/thr_x/REPORT.md); `notes.md` is relative.",
        ),
      ],
      { hostless: true },
    );
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        path: "/Users/me/.bb/thread-storage/thr_x/REPORT.md",
        hostId: "host_primary",
        fileTarget: {
          kind: "host",
          hostId: "host_primary",
          path: "/Users/me/.bb/thread-storage/thr_x/REPORT.md",
        },
      }),
    ]);
    expect(checks).toEqual([
      {
        hostId: "host_primary",
        paths: ["/Users/me/.bb/thread-storage/thr_x/REPORT.md"],
      },
    ]);
  });

  it("keeps attached files on the machine they were attached from", async () => {
    const { harness } = setup([
      turnRequest(1, [
        { type: "text", text: "look", mentions: [] },
        { type: "localImage", path: "/shots/a.png", hostId: "host_laptop" },
      ]),
    ]);
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        path: "/shots/a.png",
        hostId: "host_laptop",
        kinds: ["message"],
        fileTarget: {
          kind: "host",
          hostId: "host_laptop",
          path: "/shots/a.png",
        },
      }),
    ]);
  });

  it("keeps a file on the machine it was first found on; the same path elsewhere is its own source", async () => {
    const { harness, events } = setup([
      agentReply(1, "Notes in [notes](/tmp/notes.md)."),
    ]);
    expect(await list(harness)).toEqual([
      expect.objectContaining({ path: "/tmp/notes.md", hostId: "host_env" }),
    ]);
    events.push(
      turnRequest(2, [
        { type: "text", text: "mine", mentions: [] },
        { type: "localFile", path: "/tmp/notes.md", hostId: "host_laptop" },
      ]),
      agentReply(3, "Again [notes](/tmp/notes.md)."),
    );
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        hostId: "host_laptop",
        kinds: ["message"],
        mentions: 1,
      }),
      expect.objectContaining({
        hostId: "host_env",
        kinds: ["agent"],
        mentions: 2,
      }),
    ]);
    await harness.callRpc("setPinned", {
      threadId: "thr_1",
      target: "/tmp/notes.md",
      hostId: "host_laptop",
      pinned: true,
    });
    await harness.callRpc("remove", {
      threadId: "thr_1",
      target: "/tmp/notes.md",
      hostId: null,
    });
    expect(await list(harness)).toEqual([
      expect.objectContaining({ hostId: "host_laptop", pinned: true }),
    ]);
  });

  it("lists folders chat links, past the file extension filter, with their kind", async () => {
    const { harness } = setup([
      agentReply(1, "See [the docs](docs/) and [plan](docs/plan.md)."),
    ]);
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        path: "/work/repo/docs",
        folder: true,
        title: "the docs",
      }),
      expect.objectContaining({
        path: "/work/repo/docs/plan.md",
        folder: false,
      }),
    ]);
    const output = await harness.runCli(["add", "notes/", "--json"], {
      threadId: "thr_1",
    });
    expect(output.stdout).toContain('"folder": true');
  });

  it("checks a file once when found, again only when mentioned again, never when listing", async () => {
    const { harness, events, checks, missing } = setup(
      [agentReply(1, "Plan in `PLAN.md`, design in [design](design.md).")],
      { missing: ["/work/repo/design.md"] },
    );
    expect(await targets(harness)).toEqual(["/work/repo/PLAN.md"]);
    expect(checks).toHaveLength(1);
    await list(harness);
    await list(harness);
    expect(checks).toHaveLength(1);
    missing.delete("/work/repo/design.md");
    expect(await targets(harness)).toEqual(["/work/repo/PLAN.md"]);
    events.push(agentReply(2, "Now [design](design.md) exists."));
    expect(await targets(harness)).toEqual([
      "/work/repo/PLAN.md",
      "/work/repo/design.md",
    ]);
    expect(checks).toEqual([
      {
        hostId: "host_env",
        paths: ["/work/repo/PLAN.md", "/work/repo/design.md"],
      },
      { hostId: "host_env", paths: ["/work/repo/design.md"] },
    ]);
  });

  it("does not check files the agent only read or edited", async () => {
    const { harness, checks } = setup([
      itemEvent(1, {
        type: "fileRead",
        id: "r",
        path: "/work/repo/a.md",
        status: "completed",
      }),
      itemEvent(2, {
        type: "fileChange",
        id: "c",
        status: "completed",
        changes: [{ path: "/work/repo/b.md", kind: "update" }],
      }),
    ]);
    expect(await targets(harness)).toEqual([]);
    expect(checks).toEqual([]);
  });

  it("shows a missing file you added or pinned and marks it missing", async () => {
    const { harness } = setup([], { missing: ["/work/repo/gone.md"] });
    await harness.callRpc("add", addInput("gone.md"));
    expect(await list(harness)).toEqual([
      expect.objectContaining({ path: "/work/repo/gone.md", exists: false }),
    ]);
  });

  it("adds a file on the machine the caller names", async () => {
    const { harness } = setup([]);
    await harness.callRpc("add", {
      ...addInput("/srv/log.md"),
      hostId: "host_other",
    });
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        path: "/srv/log.md",
        hostId: "host_other",
        fileTarget: { kind: "host", hostId: "host_other", path: "/srv/log.md" },
      }),
    ]);
  });

  it("refuses a relative path it cannot place", async () => {
    const { harness } = setup([], { hostless: true });
    await expect(harness.callRpc("add", addInput("docs/a.md"))).rejects.toThrow(
      "Cannot tell which machine",
    );
  });

  it("resolves relative file paths you add, pin or remove against the workspace", async () => {
    const { harness } = setup([
      agentReply(1, "See [the design](docs/design.md)."),
    ]);
    expect(
      (
        await harness.runCli(["add", "docs/design.md", "--title", "Design"], {
          threadId: "thr_1",
        })
      ).exitCode,
    ).toBe(0);
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        path: "/work/repo/docs/design.md",
        title: "Design",
        kinds: ["agent", "added"],
      }),
    ]);
    expect(
      (await harness.runCli(["pin", "docs/design.md"], { threadId: "thr_1" }))
        .exitCode,
    ).toBe(0);
    expect((await list(harness))[0]?.pinned).toBe(true);
    expect(
      (
        await harness.runCli(["remove", "./docs/design.md"], {
          threadId: "thr_1",
        })
      ).exitCode,
    ).toBe(0);
    expect(await targets(harness)).toEqual([]);
  });

  it("reorders pinned sources from the CLI", async () => {
    const { harness } = setup([
      userMessage(1, "https://a.dev https://b.dev https://c.dev"),
    ]);
    for (const target of ["https://a.dev", "https://b.dev", "https://c.dev"]) {
      await harness.runCli(["pin", target], { threadId: "thr_1" });
    }
    const run = (args: string[]) =>
      harness.runCli(["move", ...args], { threadId: "thr_1" });
    expect((await run(["https://c.dev", "--last"])).exitCode).toBe(0);
    expect((await run(["https://a.dev", "--first"])).exitCode).toBe(0);
    expect(
      (await run(["https://b.dev", "--after", "https://c.dev"])).exitCode,
    ).toBe(0);
    expect(await targets(harness)).toEqual([
      "https://a.dev/",
      "https://c.dev/",
      "https://b.dev/",
    ]);
    expect(
      (await run(["https://c.dev", "--before", "https://a.dev"])).exitCode,
    ).toBe(0);
    expect(await targets(harness)).toEqual([
      "https://c.dev/",
      "https://a.dev/",
      "https://b.dev/",
    ]);
    expect((await run(["https://c.dev"])).exitCode).toBe(2);
    const notPinned = await harness.runCli(
      ["move", "https://x.dev", "--first"],
      { threadId: "thr_1" },
    );
    expect(notPinned.exitCode).not.toBe(0);
    expect(notPinned.stderr).toContain("Not a pinned source");
  });

  it("hides search-only links and can stop auto adding web links", async () => {
    const { harness } = setup([
      itemEvent(1, {
        type: "webSearch",
        id: "s",
        queries: ["q"],
        resultText: "https://found.dev https://cited.dev",
      }),
      agentReply(2, "per https://cited.dev"),
    ]);
    expect(await targets(harness)).toEqual(["https://cited.dev/"]);
    await harness.setSettings({ [AUTO_ADD_WEB_LINKS_SETTING]: false });
    expect(await targets(harness)).toEqual([]);
  });

  it("lists only allowed domains, keeping links you pinned", async () => {
    const { harness } = setup([
      agentReply(
        1,
        "https://github.com/get-bb/bb https://docs.github.com/x https://elsewhere.dev",
      ),
      agentReply(2, "https://pinned.dev"),
    ]);
    await harness.callRpc("setPinned", {
      threadId: "thr_1",
      target: "https://pinned.dev",
      hostId: null,
      pinned: true,
    });
    await harness.setSettings({ [AUTO_ADD_DOMAINS_SETTING]: "github.com" });
    expect(await targets(harness)).toEqual([
      "https://pinned.dev/",
      "https://github.com/get-bb/bb",
      "https://docs.github.com/x",
    ]);
  });

  it("auto adds only files with the listed extensions, images included", async () => {
    const { harness } = setup([
      agentReply(
        1,
        "See [plan](/work/repo/PLAN.md), ![shot](/work/repo/shot.PNG) and [code](/work/repo/src/app.ts).",
      ),
    ]);
    expect(await targets(harness)).toEqual([
      "/work/repo/PLAN.md",
      "/work/repo/shot.PNG",
    ]);
    await harness.callRpc("setPinned", {
      threadId: "thr_1",
      target: "/work/repo/src/app.ts",
      hostId: null,
      pinned: true,
    });
    expect(await targets(harness)).toEqual([
      "/work/repo/src/app.ts",
      "/work/repo/PLAN.md",
      "/work/repo/shot.PNG",
    ]);
    await harness.setSettings({ [AUTO_ADD_FILE_EXTENSIONS_SETTING]: ".ts" });
    expect(await targets(harness)).toEqual(["/work/repo/src/app.ts"]);
    await harness.setSettings({ [AUTO_ADD_FILE_LINKS_SETTING]: false });
    expect(await targets(harness)).toEqual(["/work/repo/src/app.ts"]);
  });

  it("follows image settings for web and file images", async () => {
    const { harness } = setup([
      agentReply(
        1,
        "![chart](https://img.example.com/c.png) ![local](/work/repo/c.png)",
      ),
    ]);
    expect(await targets(harness)).toEqual([
      "https://img.example.com/c.png",
      "/work/repo/c.png",
    ]);
    await harness.setSettings({ [AUTO_ADD_WEB_LINKS_SETTING]: false });
    expect(await targets(harness)).toEqual(["/work/repo/c.png"]);
  });

  it("lets the agent save sources that show past the auto add filters", async () => {
    const { harness } = setup([userMessage(1, "https://removed.dev")]);
    await harness.callRpc("remove", {
      threadId: "thr_1",
      target: "https://removed.dev",
      hostId: null,
    });
    await harness.setSettings({ [AUTO_ADD_DOMAINS_SETTING]: "github.com" });
    const result = await harness.callAgentTool(
      SAVE_SOURCES_TOOL,
      {
        sources: [
          { target: "https://docs.bb.dev/guide", title: "bb guide" },
          { target: "src/app.ts" },
          { target: "https://removed.dev" },
          { target: "not a thing" },
        ],
      },
      { threadId: "thr_1" },
    );
    expect(result).toBe(
      [
        "Saved https://docs.bb.dev/guide",
        "Saved /work/repo/src/app.ts",
        "Skipped not a thing: not an http(s) URL or a file path",
        "Skipped https://removed.dev/: the user removed it from Sources",
      ].join("\n"),
    );
    expect(await list(harness)).toEqual([
      expect.objectContaining({
        url: "https://docs.bb.dev/guide",
        title: "bb guide",
        kinds: ["saved"],
      }),
      expect.objectContaining({
        path: "/work/repo/src/app.ts",
        kinds: ["saved"],
      }),
    ]);
    expect(
      await harness.callAgentTool(
        SAVE_SOURCES_TOOL,
        { sources: [{ target: "https://removed.dev" }] },
        { threadId: "thr_1" },
      ),
    ).toMatchObject({ isError: true });
  });

  it("indexes a thread from before the plugin from its latest turn on", async () => {
    const { harness, reads } = setup(
      [
        userMessage(1, "https://old.dev"),
        agentReply(2, "https://old-reply.dev"),
        userMessage(3, "https://latest.dev"),
        agentReply(4, "https://latest-reply.dev"),
      ],
      { createdAt: 0 },
    );
    expect(await targets(harness)).toEqual([
      "https://latest-reply.dev/",
      "https://latest.dev/",
    ]);
    expect(reads).toContainEqual(
      expect.objectContaining({ afterSeq: 2, order: "asc" }),
    );
  });

  it("lists and adds sources from the CLI in the calling thread", async () => {
    const { harness } = setup([
      agentReply(1, "[Spec](https://example.com/spec)"),
    ]);
    expect(
      (
        await harness.runCli(
          ["add", "https://bb.dev/docs", "--title", "bb docs", "--pin"],
          { threadId: "thr_1" },
        )
      ).exitCode,
    ).toBe(0);
    const listed = await harness.runCli(["list", "--markdown"], {
      threadId: "thr_1",
    });
    expect(listed.stdout).toBe(
      "- [bb docs](https://bb.dev/docs)\n- [Spec](https://example.com/spec)\n",
    );
    expect(
      (
        await harness.runCli(["add", "/srv/PLAN.md", "--host", "host_other"], {
          threadId: "thr_1",
        })
      ).exitCode,
    ).toBe(0);
    expect(
      (await harness.runCli(["list", "--json"], { threadId: "thr_1" })).stdout,
    ).toContain('"hostId": "host_other"');
    expect(
      (await harness.runCli(["add", "not a thing"], { threadId: "thr_1" }))
        .exitCode,
    ).toBe(2);
    expect((await harness.runCli(["list"], {})).exitCode).toBe(2);
  });
});
