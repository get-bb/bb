import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import entry, { createDocsPlugin } from "./server";

type PluginApi = ReturnType<typeof createFakePluginHost>["bb"];

async function simpleNotes(bb: PluginApi) {
  await startPlugin(entry, { bb });
}

function published(...tags: string[]): string[] {
  return tags.flatMap((tag) => [`svc.simple-notes.tag:${tag}`, tag]);
}

const temporaryDirectories: string[] = [];
const searchSignal = new AbortController().signal;

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function loadNotebook(
  notes: Record<string, string>,
  watchVault?: NonNullable<Parameters<typeof createDocsPlugin>[0]>,
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "bb-simple-notes-"));
  temporaryDirectories.push(directory);
  await Promise.all(
    Object.entries(notes).map(([name, content]) =>
      writeFile(path.join(directory, name), content),
    ),
  );
  const host = createFakePluginHost({
    pluginId: "simple-notes",
    sdk: {
      files: {
        listPaths: async () => ({
          paths: Object.keys(notes).map((name) => ({
            kind: "file" as const,
            path: name,
            name,
            score: 0,
            positions: [],
          })),
          truncated: false,
        }),
        read: async ({ path: filePath }) => {
          const content = await readFile(filePath, "utf8");
          return {
            path: filePath,
            content,
            contentEncoding: "utf8" as const,
            mimeType: "text/markdown",
            sizeBytes: Buffer.byteLength(content),
            modifiedAtMs: 1,
            sha256: "test-sha",
          };
        },
        write: async () => ({
          outcome: "written" as const,
          sha256: "written-sha",
          sizeBytes: 1,
        }),
        mkdir: async () => ({ ok: true as const }),
        move: async () => ({ ok: true as const }),
        remove: async () => ({ ok: true as const }),
        createPreview: async () => ({
          baseUrl: "/api/v1/file-previews/test",
          expiresAtMs: Date.now() + 60_000,
        }),
      },
      hosts: { list: async () => [] },
    },
  });
  await startPlugin(createDocsPlugin(watchVault), { bb: host.bb });
  host.bb.storage
    .database()
    .prepare("UPDATE vaults SET root_path = ? WHERE id = 'personal'")
    .run(directory);
  host.harness.sdk.calls.length = 0;
  const watchRead = async (method: string, input: Record<string, string>) => {
    const abort = host.harness.experimental_watchRpc(method, { input });
    await new Promise<void>((resolve) => setImmediate(resolve));
    return { abort };
  };
  return { ...host, directory, watchRead };
}

interface VirtualFile {
  content: string;
  contentEncoding: "base64" | "utf8";
  modifiedAtMs: number;
}

function virtualSha(file: VirtualFile): string {
  return createHash("sha256")
    .update(Buffer.from(file.content, file.contentEncoding))
    .digest("hex");
}

async function loadVirtualSyncVault(initial: Record<string, VirtualFile>) {
  const files = new Map<string, VirtualFile>(Object.entries(initial));
  const directories = new Set<string>(["/vault", "/work"]);
  let concurrentWrite: { path: string; content: string } | null = null;
  const addParents = (filePath: string) => {
    let current = path.posix.dirname(filePath);
    while (current !== "/" && !directories.has(current)) {
      directories.add(current);
      current = path.posix.dirname(current);
    }
  };
  for (const filePath of files.keys()) addParents(filePath);
  const setUtf8 = (filePath: string, content: string) => {
    addParents(filePath);
    files.set(filePath, {
      content,
      contentEncoding: "utf8",
      modifiedAtMs: Date.now(),
    });
  };
  const host = createFakePluginHost({
    pluginId: "simple-notes",
    sdk: {
      files: {
        async listPaths(args) {
          const prefix = args.path.endsWith("/") ? args.path : `${args.path}/`;
          const paths = [
            ...(args.includeDirectories
              ? [...directories]
                  .filter((entry) => entry.startsWith(prefix))
                  .map((entry) => ({
                    kind: "directory" as const,
                    path: entry.slice(prefix.length),
                    name: path.posix.basename(entry),
                    score: 0,
                    positions: [],
                  }))
              : []),
            ...(args.includeFiles
              ? [...files.keys()]
                  .filter((entry) => entry.startsWith(prefix))
                  .map((entry) => ({
                    kind: "file" as const,
                    path: entry.slice(prefix.length),
                    name: path.posix.basename(entry),
                    score: 0,
                    positions: [],
                  }))
              : []),
          ];
          return { paths, truncated: false };
        },
        async read(args) {
          const file = files.get(args.path);
          if (!file)
            throw new Error(`ENOENT: Path does not exist: ${args.path}`);
          return {
            path: args.path,
            content: file.content,
            contentEncoding: file.contentEncoding,
            mimeType: file.contentEncoding === "utf8" ? "text/plain" : null,
            sizeBytes: Buffer.from(file.content, file.contentEncoding).length,
            modifiedAtMs: file.modifiedAtMs,
            sha256: virtualSha(file),
          };
        },
        async write(args) {
          const pending = concurrentWrite;
          if (pending && pending.path === args.path) {
            concurrentWrite = null;
            setUtf8(pending.path, pending.content);
            const current = files.get(pending.path);
            if (!current)
              throw new Error("Concurrent test write was not stored");
            return {
              outcome: "conflict" as const,
              currentSha256: virtualSha(current),
            };
          }
          const current = files.get(args.path);
          const currentSha = current ? virtualSha(current) : null;
          if (
            args.expectedSha256 !== undefined &&
            args.expectedSha256 !== currentSha
          ) {
            return { outcome: "conflict" as const, currentSha256: currentSha };
          }
          const next = {
            content: args.content,
            contentEncoding: args.contentEncoding ?? "utf8",
            modifiedAtMs: Date.now(),
          } satisfies VirtualFile;
          addParents(args.path);
          files.set(args.path, next);
          return {
            outcome: "written" as const,
            sha256: virtualSha(next),
            sizeBytes: Buffer.from(next.content, next.contentEncoding).length,
          };
        },
        async mkdir(args) {
          directories.add(args.path);
          addParents(args.path);
          return { ok: true as const };
        },
        async remove(args) {
          if (files.delete(args.path)) return { ok: true as const };
          if (!directories.has(args.path))
            throw new Error(`ENOENT: Path does not exist: ${args.path}`);
          const prefix = `${args.path}/`;
          if (
            !args.recursive &&
            ([...files.keys()].some((entry) => entry.startsWith(prefix)) ||
              [...directories].some((entry) => entry.startsWith(prefix)))
          )
            throw new Error("Directory is not empty");
          directories.delete(args.path);
          for (const entry of files.keys())
            if (entry.startsWith(prefix)) files.delete(entry);
          for (const entry of directories)
            if (entry.startsWith(prefix)) directories.delete(entry);
          return { ok: true as const };
        },
        async move(args) {
          const from = args.sourcePath;
          const to = args.destinationPath;
          if (!files.has(from) && !directories.has(from))
            throw new Error("ENOENT");
          if (files.has(to) || directories.has(to)) throw new Error("EEXIST");
          for (const [entry, file] of [...files]) {
            if (entry === from || entry.startsWith(`${from}/`)) {
              files.delete(entry);
              files.set(to + entry.slice(from.length), file);
            }
          }
          for (const entry of [...directories]) {
            if (entry === from || entry.startsWith(`${from}/`)) {
              directories.delete(entry);
              directories.add(to + entry.slice(from.length));
            }
          }
          addParents(to);
          return { ok: true as const };
        },
        async createPreview() {
          return { baseUrl: "/preview", expiresAtMs: Date.now() + 60_000 };
        },
        async list() {
          return { paths: [], truncated: false };
        },
      },
      hosts: { list: async () => [] },
    },
  });
  await simpleNotes(host.bb);
  host.bb.storage
    .database()
    .prepare("UPDATE vaults SET root_path = ? WHERE id = 'personal'")
    .run("/vault");
  host.harness.sdk.calls.length = 0;
  return {
    ...host,
    files,
    directories,
    setUtf8,
    conflictNextWrite(path: string, content: string) {
      concurrentWrite = { path, content };
    },
  };
}

describe("Docs RPC contract", () => {
  it("returns HTTP 400 envelopes for invalid JSON and request input", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });

    const invalidJson = await harness.fetchHttp("POST", "/read", {
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(invalidJson.status).toBe(400);
    await expect(invalidJson.json()).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_json" },
    });

    const invalidInput = await harness.fetchHttp("POST", "/read", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "../outside.md" }),
    });
    expect(invalidInput.status).toBe(400);
    await expect(invalidInput.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: ["path"] }],
      },
    });

    const invalidContent = await harness.fetchHttp("POST", "/write", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "plan.md", content: 42 }),
    });
    expect(invalidContent.status).toBe(400);
    await expect(invalidContent.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: ["content"] }],
      },
    });
  });
});

describe("Docs mention provider", () => {
  it("shares note reads across overlapping searches and subsequent keystrokes", async () => {
    const { harness } = await loadNotebook({
      "roadmap.md": "# Product Roadmap\n\nQuarterly priorities",
      "meeting.md": "# Standup\n\nLaunch checklist",
    });
    const provider = harness.registrations.mentionProviders[0]!;
    const search = (query: string) =>
      provider.search({
        trigger: "@",
        query,
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      });

    const [roadmap, meeting] = await Promise.all([
      search("roadmap"),
      search("launch"),
    ]);
    expect(roadmap.map((item) => item.title)).toEqual(["Product Roadmap"]);
    expect(meeting.map((item) => item.title)).toEqual(["Standup"]);
    expect(await search("quarterly")).toEqual(roadmap);
    expect(harness.sdk.callsTo("files.listPaths")).toHaveLength(1);
    expect(harness.sdk.callsTo("files.read")).toHaveLength(2);
  });

  it("refreshes cached mentions after saves, moves, deletions, and external edits", async () => {
    const { harness, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "# Original",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    const provider = harness.registrations.mentionProviders[0]!;
    const search = () =>
      provider.search({
        trigger: "@",
        query: "",
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      });
    expect(await search()).toMatchObject([{ title: "Original" }]);
    await harness.callRpc("saveNote", { path: "plan.md", content: "# Saved" });
    expect(await search()).toMatchObject([{ title: "Saved" }]);
    await harness.callRpc("saveOpenedFile", {
      source: {
        kind: "host",
        threadId: null,
        projectId: null,
        environmentId: null,
      },
      path: "/vault/plan.md",
      content: "# Edited in file opener",
    });
    expect(await search()).toMatchObject([{ title: "Edited in file opener" }]);
    await harness.callRpc("movePath", { from: "plan.md", to: "renamed.md" });
    expect(await search()).toMatchObject([{ id: "personal:renamed.md" }]);

    setUtf8("/vault/renamed.md", "# External edit");
    expect(await provider.resolve("personal:renamed.md")).toMatchObject({
      context: expect.stringContaining("# External edit"),
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 10_001);
    try {
      expect(await search()).toMatchObject([{ title: "External edit" }]);
    } finally {
      clock.mockRestore();
    }
    await harness.callRpc("deletePath", { path: "renamed.md" });
    expect(await search()).toEqual([]);
  });

  it("retries a failed vault scan instead of caching the failure", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const listPaths = vi
      .fn()
      .mockRejectedValueOnce(new Error("Host offline"))
      .mockResolvedValue({
        paths: [
          {
            kind: "file",
            path: "plan.md",
            name: "plan.md",
            score: 0,
            positions: [],
          },
        ],
        truncated: false,
      });
    harness.sdk.stub("files.listPaths", listPaths);
    const provider = harness.registrations.mentionProviders[0]!;
    const context = {
      trigger: "@" as const,
      query: "plan",
      projectId: null,
      threadId: null,
      experimental_signal: searchSignal,
    };
    await expect(provider.search(context)).rejects.toThrow("Host offline");
    expect(await provider.search(context)).toMatchObject([{ title: "Plan" }]);
    expect(listPaths).toHaveBeenCalledTimes(2);
  });

  it("stops scanning further vaults once the search is aborted", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const other = await mkdtemp(path.join(os.tmpdir(), "bb-simple-notes-"));
    temporaryDirectories.push(other);
    await harness.callRpc("createVault", { name: "Work", rootPath: other });
    const controller = new AbortController();
    const listedRoots: string[] = [];
    harness.sdk.stub("files.listPaths", async (args: { path: string }) => {
      listedRoots.push(args.path);
      controller.abort();
      return { paths: [], truncated: false };
    });
    const provider = harness.registrations.mentionProviders[0]!;
    await expect(
      provider.search({
        trigger: "@",
        query: "plan",
        projectId: null,
        threadId: null,
        experimental_signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(listedRoots).toHaveLength(1);
  });

  it("bounds parallel summary reads while preserving tied result order", async () => {
    const { harness } = await loadNotebook(
      Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`plan-${i}.md`, "# Plan"]),
      ),
    );
    let active = 0;
    let peak = 0;
    harness.sdk.stub("files.read", async () => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return {
        path: "/plan.md",
        content: "# Plan",
        contentEncoding: "utf8",
        sizeBytes: 6,
        modifiedAtMs: 1,
        sha256: "test-sha",
      };
    });
    const rows = await harness.registrations.mentionProviders[0]!.search({
      trigger: "@",
      query: "plan",
      projectId: null,
      threadId: null,
      experimental_signal: searchSignal,
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(rows.map((row) => row.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `personal:plan-${i}.md`),
    );
  });

  it("searches note titles, previews, and filenames", async () => {
    const { harness } = await loadNotebook({
      "roadmap.md": "# Product Roadmap\n\nQuarterly priorities",
      "meeting-notes.md": "# Standup\n\nLaunch checklist",
    });
    const provider = harness.registrations.mentionProviders[0]!;

    expect(provider).toMatchObject({
      id: "note",
      label: "Docs",
      triggers: ["@"],
    });
    await expect(
      provider.search({
        trigger: "@",
        query: "launch",
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      }),
    ).resolves.toEqual([
      {
        id: "personal:meeting-notes.md",
        title: "Standup",
        subtitle: "Personal · Launch checklist",
        icon: "FileText",
      },
    ]);
  });

  it("ignores YAML frontmatter when deriving note titles and previews", async () => {
    const { harness } = await loadNotebook({
      "defensibility.md": [
        "---",
        "type: knowledge",
        "summary: Product strategy metadata",
        "---",
        "# AI application-layer defensibility",
        "",
        "Durable product strategy.",
      ].join("\n"),
    });
    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "defensibility",
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      }),
    ).resolves.toEqual([
      {
        id: "personal:defensibility.md",
        title: "AI application-layer defensibility",
        subtitle: "Personal · Durable product strategy.",
        icon: "FileText",
      },
    ]);
  });

  it("uses a YAML frontmatter title when the body has no document heading", async () => {
    const { harness } = await loadNotebook({
      "california-report.md": [
        "---",
        'title: "6th Annual Report: Evaluation of California\'s Caregiver Services"',
        "type: knowledge",
        "---",
        "## Key findings used in wiki",
        "",
        "CareNav assessments identify unmet caregiver needs.",
      ].join("\n"),
    });
    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "california",
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      }),
    ).resolves.toEqual([
      {
        id: "personal:california-report.md",
        title:
          "6th Annual Report: Evaluation of California's Caregiver Services",
        subtitle:
          "Personal · Key findings used in wiki CareNav assessments identify unmet caregiver needs.",
        icon: "FileText",
      },
    ]);
  });

  it("drops only a heading that repeats the frontmatter title", async () => {
    const { harness } = await loadNotebook({
      "echoed-title.md": [
        "---",
        "title: Caregiver services",
        "---",
        "# Caregiver services",
        "",
        "CareNav assessments identify unmet caregiver needs.",
      ].join("\n"),
    });
    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "echoed",
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      }),
    ).resolves.toEqual([
      {
        id: "personal:echoed-title.md",
        title: "Caregiver services",
        subtitle:
          "Personal · CareNav assessments identify unmet caregiver needs.",
        icon: "FileText",
      },
    ]);
  });

  it("keeps a section opened by a thematic break in the preview", async () => {
    const { harness } = await loadNotebook({
      "thematic-break.md": "---\n\nSome intro text.\n\n---\n\nMore text.\n",
    });
    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "thematic",
        projectId: null,
        threadId: null,
        experimental_signal: searchSignal,
      }),
    ).resolves.toMatchObject([
      { subtitle: "Personal · Some intro text. More text." },
    ]);
  });

  it("resolves the note's current content at send time", async () => {
    const { harness } = await loadNotebook({
      "ideas.md": "# Fresh Ideas\n\nBuild the mention flow.",
    });
    const provider = harness.registrations.mentionProviders[0]!;

    await expect(provider.resolve("personal:ideas.md")).resolves.toEqual({
      context:
        "Docs document (personal/ideas.md):\nSHA-256: test-sha\n\n# Fresh Ideas\n\nBuild the mention flow.\n\nProposal version: none. Use bb docs propose to suggest changes for approval.",
    });
    expect(harness.sdk.callsTo("files.read")).toMatchObject([
      [
        {
          path: path.join(temporaryDirectories[0]!, "ideas.md"),
          rootPath: temporaryDirectories[0],
        },
      ],
    ]);
  });
});

describe("Docs vault operations", () => {
  it.each([false, true])(
    "lists vaults with current host records when file listing fails: %s",
    async (listingFails) => {
      const { harness } = await loadNotebook({ "draft.md": "# Draft" });
      const host = makeHostResponse();
      harness.sdk.stub("hosts.list", async () => [host]);
      if (listingFails) {
        harness.sdk.stub("files.listPaths", async () => {
          throw new Error("Host unavailable");
        });
      }

      await expect(
        harness.behavior.callRpc("listNotes", { vaultId: "personal" }),
      ).resolves.toMatchObject({
        vaults: [expect.objectContaining({ id: "personal" })],
        hosts: [
          expect.objectContaining({
            id: host.id,
            name: host.name,
            status: host.status,
          }),
        ],
        notes: listingFails
          ? []
          : [expect.objectContaining({ path: "draft.md" })],
        error: listingFails ? "Host unavailable" : null,
      });
    },
  );

  it("creates the initial Personal vault without exposing a folder setting", async () => {
    const host = createFakePluginHost({
      pluginId: "simple-notes",
      sdk: {
        files: { mkdir: async () => ({ ok: true as const }) },
      },
    });

    await simpleNotes(host.bb);

    const result = await host.harness.runCli(["vaults", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      {
        id: "personal",
        name: "Personal",
        hostId: null,
        rootPath: path.join(os.homedir(), "Notes"),
      },
    ]);
    await expect(
      host.harness.setSettings({ directory: "/Elsewhere" }),
    ).rejects.toThrow('unknown setting "directory"');
  });

  it("keeps a frontmatter-managed document at its existing path", async () => {
    const { harness } = await loadNotebook({
      "stable-wiki-slug.md": [
        "---",
        "title: A different display title",
        "type: knowledge",
        "---",
        "# A different display title",
      ].join("\n"),
    });

    await expect(
      harness.callRpc("saveDocument", {
        vaultId: "personal",
        path: "stable-wiki-slug.md",
        content: [
          "---",
          "title: A different display title",
          "---",
          "# Edited heading",
        ].join("\n"),
        expectedSha256: "test-sha",
        renameToTitle: true,
      }),
    ).resolves.toEqual({ path: "stable-wiki-slug.md", sha256: "written-sha" });
    expect(harness.sdk.callsTo("files.move")).toEqual([]);
  });

  it("names an Untitled note after its first heading when it is saved", async () => {
    const { harness } = await loadNotebook({
      "Untitled 2.md": ["---", "tags: [a]", "---", "# Brand new title"].join(
        "\n",
      ),
    });

    await expect(
      harness.callRpc("saveDocument", {
        vaultId: "personal",
        path: "Untitled 2.md",
        content: ["---", "tags: [a]", "---", "# Brand new title"].join("\n"),
        expectedSha256: "test-sha",
        renameToTitle: true,
      }),
    ).resolves.toEqual({ path: "brand-new-title.md", sha256: "written-sha" });
    expect(harness.sdk.callsTo("files.move")).toHaveLength(1);
  });

  it("keeps a named note at its path when its heading changes", async () => {
    const { harness } = await loadNotebook({
      "old-slug.md": "# Old title\n",
    });

    await expect(
      harness.callRpc("saveDocument", {
        vaultId: "personal",
        path: "old-slug.md",
        content: "# Brand new title\n",
        expectedSha256: "test-sha",
        renameToTitle: true,
      }),
    ).resolves.toEqual({ path: "old-slug.md", sha256: "written-sha" });
    expect(harness.sdk.callsTo("files.move")).toEqual([]);
  });

  it("refuses hostless workspace sync without --workspace-host", async () => {
    const { harness } = await loadVirtualSyncVault({});
    harness.sdk.stub("threads.get", () => ({ environmentId: null }));
    const result = await harness.runCli(["pull", "--all", "--into", "sync"], {
      threadId: "thr-hostless",
      cwd: "/work",
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("pass --host <machine>");
    expect(harness.sdk.callsTo("files.read")).toMatchObject([]);
  });

  it("round-trips a folder edit through pull and push without changing binary assets", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plans/plan.md": {
        content: "# Plan\n\nOriginal\n",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/vault/plans/image.bin": {
        content: "AP+AQA==",
        contentEncoding: "base64",
        modifiedAtMs: 1,
      },
    });

    const pulled = await harness.runCli(
      ["pull", "plans", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );
    expect(pulled).toMatchObject({ exitCode: 0 });
    expect(files.get("/work/sync/plans/image.bin")).toMatchObject({
      content: "AP+AQA==",
      contentEncoding: "base64",
    });
    expect(files.has("/work/sync/.bb-docs-state.json")).toBe(true);

    setUtf8("/work/sync/plans/plan.md", "# Plan\n\nEdited locally\n");
    const status = await harness.runCli(
      ["status", "sync", "--diff", "--json"],
      { cwd: "/work" },
    );
    expect(status.exitCode).toBe(4);
    expect(JSON.parse(status.stdout ?? "{}")).toMatchObject({
      outcome: "planned",
      writes: ["plans/plan.md"],
    });

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });
    expect(pushed.exitCode).toBe(0);
    expect(files.get("/vault/plans/plan.md")?.content).toBe(
      "# Plan\n\nEdited locally\n",
    );
    expect(files.get("/vault/plans/image.bin")?.content).toBe("AP+AQA==");
  });

  it("pushes newly created local files with create-only semantics", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plans/existing.md": {
        content: "existing",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    await harness.runCli(
      ["pull", "plans", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );
    setUtf8("/work/sync/plans/new.md", "created locally");

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(pushed.exitCode).toBe(0);
    expect(JSON.parse(pushed.stdout ?? "{}")).toMatchObject({
      outcome: "pushed",
      writes: ["plans/new.md"],
    });
    expect(files.get("/vault/plans/new.md")?.content).toBe("created locally");
  });

  it("reconciles remotely and locally deleted empty directories safely", async () => {
    const { harness, files, directories } = await loadVirtualSyncVault({
      "/vault/folder/keep.md": {
        content: "keep",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    directories.add("/vault/folder/remote-gone");
    directories.add("/vault/folder/local-gone");
    await harness.runCli(
      ["pull", "folder", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );

    directories.delete("/vault/folder/remote-gone");
    const refreshed = await harness.runCli(
      ["pull", "folder", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );
    expect(refreshed.exitCode).toBe(0);
    expect(JSON.parse(refreshed.stdout ?? "{}")).toMatchObject({
      deletedDirectories: ["folder/remote-gone"],
    });
    expect(directories.has("/work/sync/folder/remote-gone")).toBe(false);

    directories.delete("/work/sync/folder/local-gone");
    const safePush = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });
    expect(safePush.exitCode).toBe(0);
    expect(directories.has("/vault/folder/local-gone")).toBe(true);
    expect(JSON.parse(safePush.stdout ?? "{}")).toMatchObject({
      warnings: [{ path: "folder/local-gone" }],
    });

    const deletingPush = await harness.runCli(
      ["push", "sync", "--delete", "--json"],
      { cwd: "/work" },
    );
    expect(deletingPush.exitCode).toBe(0);
    expect(directories.has("/vault/folder/local-gone")).toBe(false);
    expect(files.has("/vault/folder/keep.md")).toBe(true);
  });

  it("preflights concurrent edits and leaves the vault copy untouched", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    const pulled = await harness.runCli(
      ["pull", "plan.md", "--dir", "sync", "--json"],
      { cwd: "/work" },
    );
    expect(pulled.exitCode).toBe(0);
    setUtf8("/work/sync/plan.md", "local edit");
    setUtf8("/vault/plan.md", "remote edit");

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });
    expect(pushed.exitCode).toBe(3);
    expect(JSON.parse(pushed.stdout ?? "{}")).toMatchObject({
      outcome: "conflict",
      conflicts: [
        { path: "plan.md", reason: "both local and vault copies changed" },
      ],
    });
    expect(files.get("/vault/plan.md")?.content).toBe("remote edit");
  });

  it("reports a post-preflight CAS race as a conflict when nothing applied", async () => {
    const { harness, files, setUtf8, conflictNextWrite } =
      await loadVirtualSyncVault({
        "/vault/plan.md": {
          content: "base",
          contentEncoding: "utf8",
          modifiedAtMs: 1,
        },
      });
    await harness.runCli(["pull", "plan.md", "--into", "sync"], {
      cwd: "/work",
    });
    setUtf8("/work/sync/plan.md", "local edit");
    conflictNextWrite("/vault/plan.md", "raced remote edit");

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(pushed.exitCode).toBe(3);
    expect(JSON.parse(pushed.stdout ?? "{}")).toMatchObject({
      outcome: "conflict",
      applied: {
        outcome: "conflict",
        written: [],
        conflicts: [{ path: "plan.md" }],
      },
    });
    expect(files.get("/vault/plan.md")?.content).toBe("raced remote edit");
  });

  it("rejects apply-level path collisions and reports only newly created directories", async () => {
    const { harness, directories } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    directories.add("/vault/existing");
    const emptyApply = {
      vaultId: "personal",
      writes: [],
      deletes: [],
      deleteDirectories: [],
      dryRun: false,
    };

    await expect(
      harness.callRpc("syncApply", {
        ...emptyApply,
        directories: ["New", "new"],
      }),
    ).rejects.toThrow(/collide/);
    await expect(
      harness.callRpc("syncApply", {
        ...emptyApply,
        directories: [],
        writes: [
          {
            path: "PLAN.md",
            content: "collision",
            contentEncoding: "utf8",
            expectedSha256: null,
          },
        ],
      }),
    ).rejects.toThrow(/collide/);

    const applied = await harness.callRpc("syncApply", {
      ...emptyApply,
      directories: ["existing", "created"],
    });
    expect(applied).toMatchObject({
      outcome: "applied",
      createdDirectories: ["created"],
      deletedDirectories: [],
    });
  });

  it("ignores local deletions by default and applies them only with --delete", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/archive/old.md": {
        content: "old",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    await harness.runCli(["pull", "archive", "--folder", "--into", "sync"], {
      cwd: "/work",
    });
    files.delete("/work/sync/archive/old.md");

    const safePush = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });
    expect(safePush.exitCode).toBe(0);
    expect(files.has("/vault/archive/old.md")).toBe(true);
    expect(JSON.parse(safePush.stdout ?? "{}")).toMatchObject({
      warnings: [{ path: "archive/old.md" }],
    });

    const deletingPush = await harness.runCli(
      ["push", "sync", "--delete", "--json"],
      { cwd: "/work" },
    );
    expect(deletingPush.exitCode).toBe(0);
    expect(files.has("/vault/archive/old.md")).toBe(false);
  });

  it("fails closed on malformed sync state with machine-readable output", async () => {
    const { harness, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    setUtf8("/work/sync/.bb-docs-state.json", "{not-json");

    const result = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout ?? "{}")).toMatchObject({
      ok: false,
      error: {
        code: "command_failed",
        message: expect.stringContaining(".bb-docs-state.json is malformed"),
      },
    });
    expect(result.stderr).toContain(".bb-docs-state.json is malformed");
  });

  it("supports whole-vault and single-file scopes and deprecates direct writes", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/a.md": {
        content: "A",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/vault/nested/b.md": {
        content: "B",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    await expect(
      harness.runCli(["pull", "a.md", "--into", "one"], { cwd: "/work" }),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(files.has("/work/one/a.md")).toBe(true);
    expect(files.has("/work/one/nested/b.md")).toBe(false);
    await expect(
      harness.runCli(["pull", "nested/b.md", "--into", "nested-one"], {
        cwd: "/work",
      }),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(
      harness.runCli(["status", "nested-one"], { cwd: "/work" }),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(
      harness.runCli(["pull", "--all", "--into", "all"], { cwd: "/work" }),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(files.has("/work/all/nested/b.md")).toBe(true);

    const direct = await harness.runCli([
      "write",
      "legacy.md",
      "--content",
      "legacy",
    ]);
    expect(direct).toMatchObject({ exitCode: 0 });
    expect(direct.stderr).toContain("Deprecated");
  });

  it("renders top-level help successfully and rejects inapplicable flags before mutation", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    const help = await harness.runCli(["--help"]);
    expect(help).toMatchObject({ exitCode: 0 });
    expect(help.stdout).toContain("bb docs pull");
    expect(help.stdout).toContain("bb docs status");
    expect(help.stdout).toContain("bb docs push");

    const statusHelp = await harness.runCli(["status", "--help"]);
    expect(statusHelp).toMatchObject({ exitCode: 0 });
    expect(statusHelp.stdout).toContain("Exit 4: changes present");
    expect(statusHelp.stdout).toContain("run bb docs push separately");
    expect(statusHelp.stdout).toContain("[<directory>]");

    const unsafePull = await harness.runCli(
      ["pull", "plan.md", "--into", "sync", "--dry-run", "--json"],
      { cwd: "/work" },
    );
    expect(unsafePull.exitCode).toBe(2);
    expect(JSON.parse(unsafePull.stdout ?? "{}")).toMatchObject({
      ok: false,
      error: {
        code: "unknown_option",
        message: "unknown option '--dry-run'",
      },
    });
    expect(unsafePull.stderr).toContain("unknown option '--dry-run'");
    expect(files.has("/work/sync/plan.md")).toBe(false);

    const unsafeRemove = await harness.runCli([
      "remove",
      "plan.md",
      "--dry-run",
      "--json",
    ]);
    expect(unsafeRemove.exitCode).toBe(2);
    expect(files.has("/vault/plan.md")).toBe(true);

    const noCommand = await harness.runCli([]);
    expect(noCommand.exitCode).toBe(2);
    expect(noCommand.stdout).toContain("bb docs <command> [options]");

    const strayArgument = await harness.runCli(["vaults", "personal"]);
    expect(strayArgument.exitCode).toBe(2);
    expect(strayArgument.stderr).toContain("unexpected argument 'personal'");

    const missingOptions = await harness.runCli(["write", "plan.md"]);
    expect(missingOptions.exitCode).toBe(2);
    expect(missingOptions.stderr).toContain(
      "missing required options: --content",
    );

    const missingArguments = await harness.runCli(["move"]);
    expect(missingArguments.exitCode).toBe(2);
    expect(missingArguments.stderr).toContain(
      "missing required arguments: <from>, <to>",
    );

    const combined = await harness.runCli(
      ["pull", "--all", "--folder", "--into", "sync"],
      { cwd: "/work" },
    );
    expect(combined.exitCode).toBe(2);
    expect(combined.stderr).toContain("--all and --folder cannot be combined");
    expect(files.has("/work/sync/plan.md")).toBe(false);
  });

  it("keeps CLI removal non-recursive unless --recursive is passed", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const rootPath = temporaryDirectories[0]!;

    await expect(harness.runCli(["remove", "empty"])).resolves.toMatchObject({
      exitCode: 0,
    });
    await expect(
      harness.runCli(["remove", "archive", "--recursive"]),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(harness.sdk.callsTo("files.remove")).toEqual([
      [
        {
          path: path.join(rootPath, "empty"),
          rootPath,
          recursive: false,
        },
      ],
      [
        {
          path: path.join(rootPath, "archive"),
          rootPath,
          recursive: true,
        },
      ],
    ]);
  });

  it("persists a manual file order per vault folder", async () => {
    const { harness } = await loadNotebook({
      "first.md": "# First",
      "second.md": "# Second",
    });

    await expect(
      harness.callRpc("reorderFiles", {
        vaultId: "personal",
        parent: "",
        paths: ["second.md", "first.md"],
      }),
    ).resolves.toEqual({ paths: ["second.md", "first.md"] });

    await expect(
      harness.callRpc("listNotes", { vaultId: "personal" }),
    ).resolves.toMatchObject({
      entryOrder: ["second.md", "first.md"],
    });
  });

  it("keeps nested mutations confined to the selected vault root", async () => {
    const { harness } = await loadNotebook({ "draft.md": "# Draft" });
    const rootPath = temporaryDirectories[0]!;

    await expect(
      harness.callRpc("createFolder", {
        vaultId: "personal",
        path: "projects",
      }),
    ).resolves.toEqual({ path: "projects" });
    await expect(
      harness.callRpc("movePath", {
        vaultId: "personal",
        from: "draft.md",
        to: "projects/plan.md",
      }),
    ).resolves.toEqual({ path: "projects/plan.md" });

    expect(harness.sdk.callsTo("files.mkdir")).toEqual([
      [
        {
          path: path.join(rootPath, "projects"),
          rootPath,
          recursive: false,
        },
      ],
    ]);
    expect(harness.sdk.callsTo("files.move")).toEqual([
      [
        {
          sourcePath: path.join(rootPath, "draft.md"),
          destinationPath: path.join(rootPath, "projects", "plan.md"),
          rootPath,
        },
      ],
    ]);
  });

  it("opens and saves absolute host Markdown files for the file opener", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const rootPath = temporaryDirectories[0]!;
    const filePath = path.join(rootPath, "plan.md");
    const source = {
      kind: "host",
      threadId: "thread_1",
      environmentId: null,
      projectId: "project_1",
    };

    await expect(
      harness.callRpc("openFile", { source, path: filePath }),
    ).resolves.toMatchObject({
      file: { content: "# Plan", sha256: "test-sha" },
      previewPath: "plan.md",
    });
    await expect(
      harness.callRpc("saveOpenedFile", {
        source,
        path: filePath,
        content: "# Updated",
        expectedSha256: "test-sha",
      }),
    ).resolves.toMatchObject({ outcome: "written", sha256: "written-sha" });
    expect(harness.sdk.callsTo("files.write").at(-1)).toEqual([
      {
        path: filePath,
        rootPath,
        content: "# Updated",
        expectedSha256: "test-sha",
      },
    ]);
  });

  it.each([
    {
      name: "an explicit host",
      source: {
        kind: "host",
        threadId: "thread_1",
        environmentId: null,
        projectId: "project_1",
        experimental_hostId: "host_remote",
      },
    },
    {
      name: "the thread environment's host",
      source: {
        kind: "host",
        threadId: "thread_1",
        environmentId: "env_remote",
        projectId: "project_1",
      },
    },
  ])(
    "routes host opener reads, previews, and saves to $name",
    async ({ source }) => {
      const rootPath = "/shared";
      const filePath = "/shared/plan.md";
      const host = createFakePluginHost({
        pluginId: "simple-notes",
        sdk: {
          files: {
            mkdir: async () => ({ ok: true as const }),
            read: async ({ hostId, path: openedPath }) => ({
              path: openedPath,
              content:
                hostId === "host_remote" ? "# Remote plan" : "# Primary plan",
              contentEncoding: "utf8" as const,
              mimeType: "text/markdown",
              sizeBytes: 13,
              modifiedAtMs: 1,
              sha256: hostId === "host_remote" ? "remote-sha" : "primary-sha",
            }),
            write: async ({ hostId }) => ({
              outcome: "written" as const,
              sha256:
                hostId === "host_remote"
                  ? "remote-written-sha"
                  : "primary-written-sha",
              sizeBytes: 21,
            }),
            createPreview: async ({ hostId }) => ({
              baseUrl:
                hostId === "host_remote"
                  ? "/remote-preview"
                  : "/primary-preview",
              expiresAtMs: Date.now() + 60_000,
            }),
          },
          environments: {
            get: async ({ environmentId }) => ({
              id: environmentId,
              hostId: "host_remote",
              path: null,
            }),
          },
        },
      });
      await simpleNotes(host.bb);
      host.harness.sdk.calls.length = 0;

      await expect(
        host.harness.callRpc("openFile", { source, path: filePath }),
      ).resolves.toEqual({
        file: {
          path: filePath,
          content: "# Remote plan",
          contentEncoding: "utf8",
          mimeType: "text/markdown",
          sizeBytes: 13,
          modifiedAtMs: 1,
          sha256: "remote-sha",
        },
        preview: expect.objectContaining({ baseUrl: "/remote-preview" }),
        previewPath: "plan.md",
      });
      await expect(
        host.harness.callRpc("saveOpenedFile", {
          source,
          path: filePath,
          content: "# Updated remote plan",
          expectedSha256: "remote-sha",
        }),
      ).resolves.toEqual({
        outcome: "written",
        sha256: "remote-written-sha",
        sizeBytes: 21,
      });

      expect(host.harness.sdk.callsTo("files.read")).toMatchObject([
        [{ hostId: "host_remote", path: filePath, rootPath }],
      ]);
      expect(host.harness.sdk.callsTo("files.createPreview")).toMatchObject([
        [{ hostId: "host_remote", rootPath }],
      ]);
      expect(host.harness.sdk.callsTo("files.write")).toEqual([
        [
          {
            hostId: "host_remote",
            path: filePath,
            rootPath,
            content: "# Updated remote plan",
            expectedSha256: "remote-sha",
          },
        ],
      ]);
    },
  );

  it("routes project-backed workspace files through the selected or primary source", async () => {
    const host = createFakePluginHost({
      pluginId: "simple-notes",
      sdk: {
        files: {
          mkdir: async () => ({ ok: true as const }),
          read: async ({ path: openedPath }) => ({
            path: openedPath,
            content: "# Project plan",
            contentEncoding: "utf8" as const,
            mimeType: "text/markdown",
            sizeBytes: 14,
            modifiedAtMs: 1,
            sha256: "project-sha",
          }),
          write: async () => ({
            outcome: "written" as const,
            sha256: "project-written-sha",
            sizeBytes: 22,
          }),
          createPreview: async () => ({
            baseUrl: "/project-preview",
            expiresAtMs: Date.now() + 60_000,
          }),
        },
        projects: {
          get: async () => ({
            sources: [
              {
                hostId: "host_remote",
                path: "/remote/project",
                isDefault: true,
                type: "local_path",
              },
              {
                hostId: "host_primary",
                path: "/primary/project",
                isDefault: false,
                type: "local_path",
              },
            ],
          }),
        },
        system: {
          config: async () => ({ primaryHostId: "host_primary" }),
        },
      },
    });
    await simpleNotes(host.bb);
    host.harness.sdk.calls.length = 0;
    const selectedSource = {
      kind: "workspace",
      threadId: null,
      environmentId: null,
      projectId: "project_1",
      experimental_hostId: "host_remote",
    };

    await expect(
      host.harness.callRpc("openFile", {
        source: selectedSource,
        path: "docs/plan.md",
      }),
    ).resolves.toMatchObject({ previewPath: "docs/plan.md" });
    await expect(
      host.harness.callRpc("saveOpenedFile", {
        source: selectedSource,
        path: "docs/plan.md",
        content: "# Updated project plan",
        expectedSha256: "project-sha",
      }),
    ).resolves.toMatchObject({ outcome: "written" });
    await expect(
      host.harness.callRpc("openFile", {
        source: {
          kind: "workspace",
          threadId: null,
          environmentId: null,
          projectId: "project_1",
        },
        path: "docs/plan.md",
      }),
    ).resolves.toMatchObject({
      previewPath: "docs/plan.md",
    });
    await expect(
      host.harness.callRpc("openFile", {
        source: { ...selectedSource, experimental_hostId: "host_missing" },
        path: "docs/plan.md",
      }),
    ).rejects.toThrow("This project has no folder on the selected host");

    expect(host.harness.sdk.callsTo("projects.get")).toMatchObject([
      [{ projectId: "project_1" }],
      [{ projectId: "project_1" }],
      [{ projectId: "project_1" }],
      [{ projectId: "project_1" }],
    ]);
    expect(host.harness.sdk.callsTo("system.config")).toMatchObject([
      [{ signal: { aborted: false } }],
    ]);
    expect(host.harness.sdk.callsTo("files.read")).toMatchObject([
      [
        {
          hostId: "host_remote",
          path: "/remote/project/docs/plan.md",
          rootPath: "/remote/project",
        },
      ],
      [
        {
          hostId: "host_primary",
          path: "/primary/project/docs/plan.md",
          rootPath: "/primary/project",
        },
      ],
    ]);
    expect(host.harness.sdk.callsTo("files.createPreview")).toMatchObject([
      [{ hostId: "host_remote", rootPath: "/remote/project" }],
      [{ hostId: "host_primary", rootPath: "/primary/project" }],
    ]);
    expect(host.harness.sdk.callsTo("files.write")).toEqual([
      [
        {
          hostId: "host_remote",
          path: "/remote/project/docs/plan.md",
          rootPath: "/remote/project",
          content: "# Updated project plan",
          expectedSha256: "project-sha",
        },
      ],
    ]);
  });

  it.each([
    [
      "C:\\bb\\thread-storage\\thread_1",
      "C:\\bb\\thread-storage\\thread_1\\reports\\plan.md",
      "C:\\bb\\thread-storage\\thread_1",
    ],
    [
      "//server/share/thread_1",
      "\\\\server\\share\\thread_1\\reports\\plan.md",
      "\\\\server\\share\\thread_1",
    ],
    ["C:", "C:\\reports\\plan.md", "C:\\"],
  ])(
    "opens and saves thread-storage Markdown on %s",
    async (storageRootPath, openedPath, canonicalRoot) => {
      const host = createFakePluginHost({
        pluginId: "simple-notes",
        sdk: {
          files: {
            mkdir: async () => ({ ok: true as const }),
            read: async ({ path: filePath }) => ({
              path: filePath,
              content: "# Thread plan",
              contentEncoding: "utf8" as const,
              mimeType: "text/markdown",
              sizeBytes: 13,
              modifiedAtMs: 1,
              sha256: "thread-sha",
            }),
            write: async () => ({
              outcome: "written" as const,
              sha256: "updated-thread-sha",
              sizeBytes: 17,
            }),
            createPreview: async () => ({
              baseUrl: "/api/v1/file-previews/thread-storage",
              expiresAtMs: Date.now() + 60_000,
            }),
          },
          threads: {
            storageLocation: async () => ({
              hostId: "host_remote",
              storageRootPath,
            }),
          },
        },
      });
      await simpleNotes(host.bb);
      host.harness.sdk.calls.length = 0;
      const source = {
        kind: "thread-storage",
        threadId: "thread_1",
        environmentId: "stale_environment",
        projectId: "project_1",
      };

      await expect(
        host.harness.callRpc("openFile", {
          source,
          path: "reports/plan.md",
        }),
      ).resolves.toMatchObject({
        file: { content: "# Thread plan", sha256: "thread-sha" },
        previewPath: "reports/plan.md",
      });
      await expect(
        host.harness.callRpc("saveOpenedFile", {
          source,
          path: "reports/plan.md",
          content: "# Updated thread",
          expectedSha256: "thread-sha",
        }),
      ).resolves.toMatchObject({
        outcome: "written",
        sha256: "updated-thread-sha",
      });

      expect(host.harness.sdk.callsTo("threads.storageLocation")).toMatchObject(
        [[{ threadId: "thread_1" }], [{ threadId: "thread_1" }]],
      );
      expect(host.harness.sdk.callsTo("files.read")).toMatchObject([
        [
          {
            hostId: "host_remote",
            path: openedPath,
            rootPath: canonicalRoot,
          },
        ],
      ]);
      expect(host.harness.sdk.callsTo("files.createPreview")).toMatchObject([
        [{ hostId: "host_remote", rootPath: canonicalRoot }],
      ]);
      expect(host.harness.sdk.callsTo("files.write")).toEqual([
        [
          {
            hostId: "host_remote",
            path: openedPath,
            rootPath: canonicalRoot,
            content: "# Updated thread",
            expectedSha256: "thread-sha",
          },
        ],
      ]);
    },
  );

  it("rejects thread-storage paths that escape the confined root", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });

    await expect(
      harness.callRpc("openFile", {
        source: {
          kind: "thread-storage",
          threadId: "thread_1",
          environmentId: "environment_1",
          projectId: "project_1",
        },
        path: "../outside.md",
      }),
    ).rejects.toThrow("Invalid thread-storage path");
    expect(harness.sdk.callsTo("threads.storageLocation")).toMatchObject([]);
  });

  function fakeWatchers() {
    const watchers: Array<{
      rootPath: string;
      onChange(relativePath: string | null): void;
      close: ReturnType<typeof vi.fn>;
    }> = [];
    const watchVault = (
      rootPath: string,
      onChange: (relativePath: string | null) => void,
    ) => {
      const watcher = { rootPath, onChange, close: vi.fn() };
      watchers.push(watcher);
      return { close: watcher.close, on: () => undefined };
    };
    return { watchers, watchVault };
  }

  it("watches a vault only while one of its documents is on screen and publishes external edits", async () => {
    const { watchers, watchVault } = fakeWatchers();
    const { harness, directory, watchRead } = await loadNotebook(
      { "plan.md": "# Plan" },
      watchVault,
    );
    expect(watchers).toHaveLength(0);
    const first = await watchRead("readDocument", {
      vaultId: "personal",
      path: "plan.md",
    });
    const second = await watchRead("listNotes", { vaultId: "personal" });
    expect(watchers.map((watcher) => watcher.rootPath)).toEqual([directory]);
    const provider = harness.registrations.mentionProviders[0]!;
    const context = {
      trigger: "@" as const,
      query: "",
      projectId: null,
      threadId: null,
      experimental_signal: searchSignal,
    };
    expect(await provider.search(context)).toMatchObject([{ title: "Plan" }]);
    await harness.callRpc("listNotes", { vaultId: "personal" });
    await writeFile(path.join(directory, "plan.md"), "# Plan\n\nNew body");
    harness.experimental_rpcInvalidations.length = 0;
    watchers[0]!.onChange("plan.md");
    await vi.waitFor(() =>
      expect(harness.experimental_rpcInvalidations).toEqual([
        published("doc:personal:plan.md", "folder:personal:plan.md"),
        [expect.stringMatching(/^read:readDocument:/)],
      ]),
    );
    await writeFile(path.join(directory, "plan.md"), "# Updated");
    harness.experimental_rpcInvalidations.length = 0;
    watchers[0]!.onChange("plan.md");
    watchers[0]!.onChange(".plan.md.tmp-1");
    await vi.waitFor(() =>
      expect(harness.experimental_rpcInvalidations).toEqual([
        published(
          "tree:personal",
          "doc:personal:plan.md",
          "folder:personal:plan.md",
        ),
        [
          expect.stringMatching(/^read:listNotes:/),
          expect.stringMatching(/^read:readDocument:/),
        ],
      ]),
    );
    expect(await provider.search(context)).toMatchObject([
      { title: "Updated" },
    ]);
    first.abort();
    expect(watchers[0]!.close).not.toHaveBeenCalled();
    second.abort();
    expect(watchers[0]!.close).toHaveBeenCalledOnce();
  });

  it("keeps peer document reads isolated when a preview and editor share a vault", async () => {
    const { watchVault, watchers } = fakeWatchers();
    const { harness, watchRead, directory } = await loadNotebook(
      { "plan.md": "# Plan", "other.md": "# Other" },
      watchVault,
    );
    const input = { vaultId: "personal", path: "plan.md" };
    const plan = await watchRead("readDocument", input);
    const preview = await watchRead("preparePreview", input);
    const other = await watchRead("readDocument", {
      ...input,
      path: "other.md",
    });
    const [editor, lease, unrelated] =
      harness.experimental_rpcInvalidations.flat();
    expect(editor).not.toBe(unrelated);
    expect(lease).toMatch(/^read:preparePreview:/);
    harness.experimental_rpcInvalidations.length = 0;
    await writeFile(path.join(directory, "plan.md"), "# Updated");
    watchers[0]!.onChange("plan.md");
    await vi.waitFor(() =>
      expect(harness.experimental_rpcInvalidations.flat()).toEqual(
        expect.arrayContaining([editor, lease, "doc:personal:plan.md"]),
      ),
    );
    expect(harness.experimental_rpcInvalidations.flat()).not.toContain(
      unrelated,
    );
    plan.abort();
    preview.abort();
    other.abort();
    expect(watchers[0]!.close).toHaveBeenCalledOnce();
    await harness.dispose();
  });

  it("answers readNote, createNote, syncSnapshot, uploadAttachment, readDocument and preparePreview under their plugin RPC names", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const note = { vaultId: "personal", path: "plan.md" };
    expect(await harness.callRpc("readNote", note)).toMatchObject({
      path: "plan.md",
      content: "# Plan",
    });
    expect(
      await harness.callRpc("createNote", {
        vaultId: "personal",
        name: "Ideas",
      }),
    ).toEqual({ path: "Ideas.md" });
    expect(
      await harness.callRpc("syncSnapshot", {
        vaultId: "personal",
        scope: { kind: "all" },
      }),
    ).toMatchObject({ files: [{ remotePath: "plan.md", content: "# Plan" }] });
    expect(
      await harness.callRpc("uploadAttachment", {
        vaultId: "personal",
        notePath: "plan.md",
        name: "chart.png",
        content: "AAAA",
      }),
    ).toMatchObject({
      path: expect.stringMatching(/^_attachments\/chart-.+\.png$/),
      result: { outcome: "written" },
    });
    expect(await harness.callRpc("readDocument", note)).toMatchObject({
      vaultId: "personal",
      path: "plan.md",
      content: "# Plan",
    });
    expect(await harness.callRpc("preparePreview", note)).toMatchObject({
      baseUrl: "/api/v1/file-previews/test",
    });
  });

  it("moves an implicit list watch when the vault selected by the read changes", async () => {
    const { watchVault, watchers } = fakeWatchers();
    const { harness, watchRead } = await loadNotebook({}, watchVault);
    const listing = await watchRead("listNotes", {});
    const other = await mkdtemp(path.join(os.tmpdir(), "bb-simple-notes-"));
    temporaryDirectories.push(other);
    await harness.callRpc("createVault", { name: "Work", rootPath: other });
    await harness.callRpc("removeVault", { vaultId: "personal" });
    expect(watchers[0]!.close).toHaveBeenCalledOnce();
    expect(watchers[1]!.rootPath).toBe(other);
    expect(watchers[1]!.close).not.toHaveBeenCalled();
    listing.abort();
    expect(watchers[1]!.close).toHaveBeenCalledOnce();
    await harness.dispose();
  });

  it("drops the watcher echo of its own save but publishes a later external edit", async () => {
    const { watchers, watchVault } = fakeWatchers();
    const { harness, directory, watchRead } = await loadNotebook(
      { "plan.md": "# Plan" },
      watchVault,
    );
    const watching = await watchRead("readDocument", {
      vaultId: "personal",
      path: "plan.md",
    });
    await harness.callRpc("saveDocument", {
      vaultId: "personal",
      path: "plan.md",
      content: "# Plan",
      expectedSha256: "test-sha",
      renameToTitle: false,
    });
    await harness.callRpc("listNotes", { vaultId: "personal" });
    harness.experimental_rpcInvalidations.length = 0;
    watchers[0]!.onChange("plan.md");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(harness.experimental_rpcInvalidations).toEqual([]);
    await harness.callRpc("saveDocument", {
      vaultId: "personal",
      path: "plan.md",
      content: "# Plan\n\nBody typed after the echo.",
      expectedSha256: "test-sha",
      renameToTitle: false,
    });
    expect(harness.experimental_rpcInvalidations).toEqual([
      published("doc:personal:plan.md"),
      [expect.stringMatching(/^read:readDocument:/)],
    ]);
    harness.experimental_rpcInvalidations.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeFile(path.join(directory, "plan.md"), "# Plan edited outside");
    watchers[0]!.onChange("plan.md");
    await vi.waitFor(() =>
      expect(harness.experimental_rpcInvalidations).toHaveLength(2),
    );
    watching.abort();
  });

  it("publishes changes in two vaults that land within one debounce", async () => {
    const { watchers, watchVault } = fakeWatchers();
    const { harness, watchRead } = await loadNotebook(
      { "plan.md": "# Plan" },
      watchVault,
    );
    const other = await mkdtemp(path.join(os.tmpdir(), "bb-simple-notes-"));
    temporaryDirectories.push(other);
    await harness.callRpc("createVault", { name: "Work", rootPath: other });
    const personal = await watchRead("listNotes", { vaultId: "personal" });
    const work = await watchRead("listNotes", { vaultId: "work" });
    harness.experimental_rpcInvalidations.length = 0;
    watchers[0]!.onChange("plan.md");
    watchers[1]!.onChange("notes.md");
    await vi.waitFor(() =>
      expect(harness.experimental_rpcInvalidations.flat()).toEqual(
        expect.arrayContaining(["doc:personal:plan.md", "doc:work:notes.md"]),
      ),
    );
    personal.abort();
    work.abort();
  });
});

describe("Docs proposals", () => {
  async function setupProposal() {
    const host = await loadVirtualSyncVault({
      "/vault/letter.md": {
        content: "A simple place.",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    const file = host.files.get("/vault/letter.md")!;
    const proposal = await host.harness.behavior.callRpc("proposeNote", {
      path: "letter.md",
      content: "A calmer space.",
      expectedSha256: virtualSha(file),
      expectedVersion: null,
    });
    return { ...host, proposal };
  }

  it("moves proposals with files and folders and clears removed paths", async () => {
    const { harness, setUtf8 } = await setupProposal();
    await harness.behavior.callRpc("movePath", {
      from: "letter.md",
      to: "drafts/letter.md",
    });
    expect(
      await harness.behavior.callRpc("readProposal", { path: "letter.md" }),
    ).toBeNull();
    expect(
      await harness.behavior.callRpc("readProposal", {
        path: "drafts/letter.md",
      }),
    ).toMatchObject({ path: "drafts/letter.md", content: "A calmer space." });
    await harness.behavior.callRpc("movePath", {
      from: "drafts",
      to: "renamed",
    });
    expect(
      await harness.behavior.callRpc("readProposal", {
        path: "renamed/letter.md",
      }),
    ).toMatchObject({ path: "renamed/letter.md" });
    await harness.behavior.callRpc("resolveProposal", {
      path: "renamed/letter.md",
      action: "accept",
      expectedVersion: 1,
    });
    await harness.behavior.callRpc("deletePath", {
      path: "renamed",
      recursive: true,
    });
    setUtf8("/vault/renamed/letter.md", "Unrelated document");
    expect(
      await harness.behavior.callRpc("readProposal", {
        path: "renamed/letter.md",
      }),
    ).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("cleans file proposals after queued edits and preserves them on failed moves", async () => {
    const { harness, setUtf8 } = await setupProposal();
    setUtf8("/vault/existing.md", "Another document");
    await expect(
      harness.behavior.callRpc("movePath", {
        from: "letter.md",
        to: "existing.md",
      }),
    ).rejects.toThrow("EEXIST");
    await Promise.all([
      harness.behavior.callRpc("updateProposal", {
        path: "letter.md",
        expectedVersion: 1,
        content: "Updated",
      }),
      harness.behavior.callRpc("deletePath", { path: "letter.md" }),
    ]);
    setUtf8("/vault/letter.md", "Replacement");
    expect(
      await harness.behavior.callRpc("readProposal", { path: "letter.md" }),
    ).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("does not expose proposals when a removed vault ID is reused", async () => {
    const { harness } = await setupProposal();
    await harness.behavior.callRpc("createVault", {
      name: "Other",
      rootPath: "/other",
    });
    await harness.behavior.callRpc("removeVault", { vaultId: "personal" });
    await harness.behavior.callRpc("createVault", {
      name: "Personal",
      rootPath: "/replacement",
    });
    expect(
      await harness.behavior.callRpc("readProposal", {
        vaultId: "personal",
        path: "letter.md",
      }),
    ).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("keeps candidates separate and restores diff after accept, undo, redo", async () => {
    const { harness, files } = await setupProposal();
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 1,
      action: "accept",
    });
    expect(files.get("/vault/letter.md")?.content).toBe("A calmer space.");
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 2,
      action: "undo",
    });
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    expect(
      await harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 3,
        action: "redo",
      }),
    ).toMatchObject({ status: "pending", version: 4 });
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    const reloaded = await harness.lifecycle.reload(simpleNotes);
    expect(
      await reloaded.harness.behavior.callRpc("readProposal", {
        path: "letter.md",
      }),
    ).toMatchObject({ status: "pending", version: 4 });
    await reloaded.harness.lifecycle.dispose();
  });

  it("rejects late replacements and restores rejected proposals with undo", async () => {
    const { harness, files } = await setupProposal();
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 1,
      action: "reject",
    });
    await expect(
      harness.behavior.callRpc("proposeNote", {
        path: "letter.md",
        expectedVersion: 1,
        expectedSha256: virtualSha(files.get("/vault/letter.md")!),
        content: "Late response",
      }),
    ).rejects.toThrow("proposal changed");
    expect(
      await harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 2,
        action: "undo",
      }),
    ).toMatchObject({ status: "pending", version: 3 });
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    await harness.lifecycle.dispose();
  });

  it("preserves external edits on acceptance and undo conflicts", async () => {
    const { harness, setUtf8, files } = await setupProposal();
    setUtf8("/vault/letter.md", "User's edit");
    await expect(
      harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 1,
        action: "accept",
      }),
    ).rejects.toThrow("document changed");
    setUtf8("/vault/letter.md", "A simple place.");
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 1,
      action: "accept",
    });
    setUtf8("/vault/letter.md", "Newer edit");
    await expect(
      harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 2,
        action: "undo",
      }),
    ).rejects.toThrow("overwrite newer edits");
    expect(files.get("/vault/letter.md")?.content).toBe("Newer edit");
    await harness.lifecycle.dispose();
  });

  it("reads CLI candidates from workspace files without writing the document", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/letter.md": {
        content: "Original",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/work/candidate.md": {
        content: "Proposed",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });
    const result = await harness.behavior.runCli([
      "propose",
      "letter.md",
      "--file",
      "/work/candidate.md",
      "--expected-sha256",
      virtualSha(files.get("/vault/letter.md")!),
      "--version",
      "none",
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout ?? "")).toMatchObject({
      content: "Proposed",
      status: "pending",
      version: 1,
    });
    expect(files.get("/vault/letter.md")?.content).toBe("Original");
    await harness.lifecycle.dispose();
  });

  it("serializes concurrent resolutions and candidate edits", async () => {
    const { harness } = await setupProposal();
    const results = await Promise.allSettled([
      harness.behavior.callRpc("updateProposal", {
        path: "letter.md",
        expectedVersion: 1,
        content: "Edited candidate",
      }),
      harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 1,
        action: "accept",
      }),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      await harness.behavior.callRpc("readProposal", { path: "letter.md" }),
    ).toMatchObject({
      content: "Edited candidate",
      status: "pending",
      version: 2,
    });
    await harness.lifecycle.dispose();
  });
});
