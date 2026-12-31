import { afterEach, describe, expect, it, vi } from "vitest";
import { PromptHistory } from "@get-bb/plugin";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import type { HistoryEntry } from "./history-prompt.js";
import plugin from "./server.js";
import { PromptLibrary } from "./contract.js";
import { STARRED_PROMPT_MIGRATIONS } from "./store.js";

function text(value: string): HistoryEntry["input"] {
  return [{ type: "text", text: value, mentions: [] }];
}

function draft(value: string) {
  return { text: value, mentions: [] };
}

function entry(
  id: string,
  createdAt: number,
  value: string,
  location: {
    projectId?: string;
    threadId?: string;
    scope?: HistoryEntry["scope"];
  } = {},
): HistoryEntry {
  return {
    id,
    createdAt,
    input: text(value),
    projectId: location.projectId ?? "proj_a",
    threadId: location.threadId ?? "thr_a",
    scope: location.scope ?? "thread",
  };
}

type HistoryListArgs = { cursor?: string; limit?: number | string };

function historyList(history: HistoryEntry[]) {
  return vi.fn(async (args: HistoryListArgs = {}) => {
    const newestFirst = [...history].sort(
      (left, right) =>
        right.createdAt - left.createdAt || right.id.localeCompare(left.id),
    );
    const start = args.cursor === undefined ? 0 : Number(args.cursor);
    const limit = Number(args.limit ?? "100");
    const end = start + limit;
    return {
      entries: newestFirst.slice(start, end),
      nextCursor: end < newestFirst.length ? String(end) : null,
    };
  });
}

async function setup(
  entries: readonly HistoryEntry[],
  override?: ReturnType<typeof historyList>,
) {
  const history = [...entries];
  const list = override ?? historyList(history);
  const fake = createFakePluginHost({
    pluginId: "prompt-library",
    sdk: {
      projects: {
        list: async () => [
          { id: "proj_a", name: "Alpha" },
          { id: "proj_b", name: "Beta" },
        ],
      },
    },
  });
  const services = [fakeService(PromptHistory, { list })];
  await startPlugin(plugin, { bb: fake.bb, services });
  const call = (method: string, input: unknown) =>
    fake.harness.behavior.callRpc(method, input);
  return { ...fake, history, list, call, services };
}

const GLOBAL = {
  scope: "global",
  projectId: null,
  threadId: null,
  composer: "follow-up",
} as const;

afterEach(() => {
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("prompt library server", () => {
  it("keeps the saved prompts of each person apart", async () => {
    const { call, harness } = await setup([]);
    const ann = harness.experimental_people.add("Ann");
    const asAnn = <T>(run: () => Promise<T>) =>
      harness.experimental_people.as(ann, run);
    const titles = async () =>
      (
        (await call("search", { ...GLOBAL, query: "" })) as {
          prompts: { title: string | null }[];
        }
      ).prompts.map(({ title }) => title);
    await call("star", { title: "Mine", prompt: draft("my prompt") });
    await asAnn(() =>
      call("star", { title: "Hers", prompt: draft("her prompt") }),
    );
    expect(await titles()).toEqual(["Mine"]);
    expect(await asAnn(titles)).toEqual(["Hers"]);
  });

  it("warms history without a browser and serves saved and recent prompts while older pages are blocked", async () => {
    const first =
      deferred<Awaited<ReturnType<ReturnType<typeof historyList>>>>();
    const older =
      deferred<Awaited<ReturnType<ReturnType<typeof historyList>>>>();
    const list = historyList([])
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => older.promise);
    const { call, harness } = await setup([], list);
    const saved = PromptLibrary.members.star.output.parse(
      await call("star", { prompt: draft("Saved review") }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(list).toHaveBeenCalledTimes(1);
    const search = (query = "") =>
      call("search", { ...GLOBAL, query, waitForHistory: false });
    await expect(search()).resolves.toMatchObject({
      prompts: [{ ...saved, kind: "starred" }],
      loading: true,
    });
    await Promise.all([search(), search()]);
    expect(list).toHaveBeenCalledTimes(1);
    first.resolve({
      entries: [entry("recent", 2, "Recent review")],
      nextCursor: "older",
    });
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await expect(search()).resolves.toMatchObject({
      prompts: [{ kind: "starred" }, { id: "recent" }],
      loading: true,
    });
    await expect(search("ancient")).resolves.toMatchObject({
      prompts: [],
      loading: true,
    });
    older.resolve({
      entries: [entry("old", 1, "Ancient review")],
      nextCursor: null,
    });
    await vi.waitFor(async () =>
      expect(await search("ancient")).toMatchObject({
        prompts: [{ id: "old" }],
        loading: false,
        historyError: null,
      }),
    );
    expect(list).toHaveBeenCalledTimes(2);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 10_000);
    await expect(
      call("search", {
        ...GLOBAL,
        query: "ancient",
        waitForHistory: false,
        refreshHistory: false,
      }),
    ).resolves.toMatchObject({ loading: false, prompts: [{ id: "old" }] });
    expect(list).toHaveBeenCalledTimes(2);
    await harness.lifecycle.dispose();
  });

  it("keeps available prompts on a failed older page and resumes that page on retry", async () => {
    const list = historyList([])
      .mockResolvedValueOnce({
        entries: [entry("recent", 2, "Recent review")],
        nextCursor: "older",
      })
      .mockRejectedValueOnce(new Error("History offline"))
      .mockResolvedValueOnce({
        entries: [entry("old", 1, "Ancient review")],
        nextCursor: null,
      });
    const { call, harness } = await setup([], list);
    await expect(call("search", { ...GLOBAL, query: "" })).rejects.toThrow(
      "History offline",
    );
    await expect(
      call("search", {
        ...GLOBAL,
        query: "",
        waitForHistory: false,
        refreshHistory: false,
      }),
    ).resolves.toMatchObject({
      prompts: [{ id: "recent" }],
      loading: false,
      historyError: "History offline",
    });
    await call("search", {
      ...GLOBAL,
      query: "",
      waitForHistory: false,
      refreshHistory: true,
    });
    await vi.waitFor(async () =>
      expect(
        await call("search", {
          ...GLOBAL,
          query: "",
          waitForHistory: false,
          refreshHistory: false,
        }),
      ).toMatchObject({
        prompts: [{ id: "recent" }, { id: "old" }],
        loading: false,
        historyError: null,
      }),
    );
    expect(list.mock.calls[2]?.[0]?.cursor).toBe("older");
    await harness.lifecycle.dispose();
  });

  it.each(["RPC", "CLI"] as const)(
    "preserves prompt identity, content and usage when naming through %s",
    async (surface) => {
      const { call, harness, services } = await setup([]);
      const saved = PromptLibrary.members.star.output.parse(
        await call("star", {
          prompt: draft("review this diff"),
          title: "  Review  ",
        }),
      );
      await call("markUsed", { id: saved.id });
      const search = async () =>
        PromptLibrary.members.search.output.parse(
          await call("search", { ...GLOBAL, query: "" }),
        );
      const before = (await search()).prompts[0]!;
      expect(before).toMatchObject({ title: "Review" });
      const rename = async (id: string, title: string | null) => {
        if (surface === "RPC") return call("setTitle", { id, title });
        const result = await harness.behavior.runCli([
          "title",
          id,
          ...(title === null ? ["--clear"] : [title]),
          "--json",
        ]);
        if (result.exitCode !== 0)
          throw new Error(result.stderr ?? result.stdout);
        return JSON.parse(result.stdout ?? "");
      };
      await rename(saved.id, "  Inspect  ");
      expect((await search()).prompts[0]).toEqual({
        ...before,
        title: "Inspect",
        titleSnippet: { text: "Inspect", highlights: [] },
      });
      expect(
        await call("star", {
          prompt: draft("review this diff"),
          title: "Ignored duplicate title",
        }),
      ).toEqual(saved);
      expect((await search()).prompts[0]).toMatchObject({ title: "Inspect" });
      await rename(saved.id, null);
      expect((await search()).prompts[0]).toEqual({
        ...before,
        title: null,
        titleSnippet: null,
      });
      await expect(rename("missing", "Title")).rejects.toThrow();
      await expect(rename(saved.id, "x".repeat(121))).rejects.toThrow();
      await rename(saved.id, "Persisted");
      const replacement = await harness.lifecycle.reload(async (bb) => {
        await startPlugin(plugin, { bb, services });
      });
      const reloaded = PromptLibrary.members.search.output.parse(
        await replacement.harness.behavior.callRpc("search", {
          ...GLOBAL,
          query: "",
        }),
      );
      expect(reloaded.prompts[0]).toEqual({
        ...before,
        title: "Persisted",
        titleSnippet: { text: "Persisted", highlights: [] },
      });
      await replacement.harness.lifecycle.dispose();
    },
  );

  it("searches title and body, prefers exact titles, and immediately reflects renamed titles", async () => {
    const { call } = await setup([
      entry("body", Date.now(), "Ship this branch carefully"),
    ]);
    const saved = PromptLibrary.members.star.output.parse(
      await call("star", {
        prompt: draft("Open a pull request"),
        title: "Ship this branch",
      }),
    );
    const search = async (query: string) =>
      PromptLibrary.members.search.output.parse(
        await call("search", { ...GLOBAL, query }),
      );
    const result = await search("ship this branch");
    expect(result.prompts.map((row) => row.id)).toEqual([saved.id, "body"]);
    expect(result.prompts[0]).toMatchObject({
      titleSnippet: {
        text: "Ship this branch",
        highlights: [
          [0, 4],
          [5, 9],
          [10, 16],
        ],
      },
    });
    expect((await search("ship request")).prompts.map((row) => row.id)).toEqual(
      [saved.id],
    );
    expect((await search("pull request")).prompts.map((row) => row.id)).toEqual(
      [saved.id],
    );
    await call("setTitle", { id: saved.id, title: "Publish" });
    expect((await search("ship")).prompts.map((row) => row.id)).toEqual([
      "body",
    ]);
    expect((await search("publish")).prompts.map((row) => row.id)).toEqual([
      saved.id,
    ]);
  });

  it("upgrades existing saved prompts without changing their content or usage", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "prompt-library",
    });
    const db = bb.storage.database();
    bb.storage.migrate(db, STARRED_PROMPT_MIGRATIONS.slice(0, 1));
    db.prepare("INSERT INTO starred_prompts VALUES (?, ?, ?, ?, ?)").run(
      "legacy",
      JSON.stringify(draft("Original prompt")),
      "Original prompt",
      100,
      200,
    );
    await startPlugin(plugin, { bb, services: [fakeService(PromptHistory)] });
    const result = await harness.behavior.runCli(["list", "--json"]);
    expect(JSON.parse(result.stdout ?? "")).toEqual([
      {
        id: "legacy",
        title: null,
        prompt: draft("Original prompt"),
        createdAt: 100,
        lastUsedAt: 200,
      },
    ]);
    await harness.lifecycle.dispose();
  });

  it("searches a full pasted prompt including text beyond 256 characters", async () => {
    const prefix =
      "Please verify the changes on this branch and explain the results. ".repeat(
        8,
      );
    const query = `${prefix}zebra`;
    const { call } = await setup([
      entry("match", 1, query),
      entry("other", 2, `${prefix}yak`),
    ]);

    await expect(call("search", { ...GLOBAL, query })).resolves.toMatchObject({
      prompts: [{ id: "match" }],
    });
  });

  it("lists starred prompts first and collapses repeated history, newest first", async () => {
    const { call } = await setup([
      entry("h1", 1, "write the release notes"),
      entry("h2", 2, "fix the timeline cache", { projectId: "proj_b" }),
      entry("h3", 3, "write the release notes"),
    ]);
    const starred = await call("star", {
      prompt: draft("fix the timeline cache"),
    });

    const result = await call("search", { ...GLOBAL, query: "" });

    expect(result).toMatchObject({
      prompts: [
        { kind: "starred", id: (starred as { id: string }).id },
        { kind: "recent", id: "h3", projectName: "Alpha", starredId: null },
        {
          kind: "recent",
          id: "h2",
          projectName: "Beta",
          starredId: (starred as { id: string }).id,
        },
      ],
    });
  });

  it("turns history mentions and attachments into a composer prompt", async () => {
    const { call } = await setup([
      {
        id: "h1",
        createdAt: 1,
        projectId: "proj_a",
        threadId: "thr_a",
        scope: "thread",
        input: [
          {
            type: "text",
            text: "see @a.ts",
            mentions: [
              {
                start: 4,
                end: 9,
                resource: {
                  kind: "path",
                  source: "workspace",
                  entryKind: "file",
                  path: "src/a.ts",
                  label: "a.ts",
                },
              },
            ],
          },
          {
            type: "text",
            text: "then #42",
            mentions: [
              {
                start: 5,
                end: 8,
                resource: {
                  kind: "plugin",
                  pluginId: "github",
                  itemId: "issues:42",
                  label: "#42",
                },
              },
            ],
          },
          { type: "localImage", path: ".bb/attachments/shot.png" },
        ],
      },
    ]);

    const result = (await call("search", {
      ...GLOBAL,
      projectId: "proj_a",
      query: "",
    })) as {
      prompts: { prompt: unknown }[];
    };

    expect(result.prompts[0]?.prompt).toEqual({
      text: "see @a.ts\n\nthen #42",
      mentions: [
        {
          from: 4,
          to: 9,
          kind: "path",
          source: "workspace",
          entryKind: "file",
          path: "src/a.ts",
          label: "a.ts",
        },
        {
          from: 16,
          to: 19,
          kind: "plugin",
          pluginId: "github",
          provider: "issues",
          id: "42",
          label: "#42",
        },
      ],
      attachments: [
        {
          type: "localImage",
          path: ".bb/attachments/shot.png",
          name: "shot.png",
          sizeBytes: 0,
        },
      ],
    });
  });

  it.each([
    { type: "localFile", ownership: { sourceProjectId: "proj_b" } },
    { type: "localImage", ownership: { sourceProjectId: "proj_b" } },
    { type: "localFile", ownership: { hostId: "machine_b" } },
    { type: "localImage", ownership: { hostId: "machine_b" } },
  ] as const)(
    "preserves extra fields on cross-project history attachments through RPC ($type, $ownership)",
    async ({ type, ownership }) => {
      const foreign = entry("foreign", 1, "@project:proj_b review", {
        projectId: "proj_b",
      });
      const attachment = {
        type,
        path: ".bb/attachments/private.txt",
        name: "private.txt",
        sizeBytes: 42,
        ...ownership,
        futureOwnership: { project: "proj_b", token: "portable" },
      };
      foreign.input = [
        {
          type: "text",
          text: "@project:proj_b review",
          mentions: [
            {
              start: 0,
              end: 15,
              resource: { kind: "project", projectId: "proj_b", label: "Beta" },
            },
          ],
        },
        attachment,
      ];
      const { call } = await setup([foreign]);
      const result = await call("search", {
        ...GLOBAL,
        projectId: "proj_a",
        query: "",
      });
      expect(result).toMatchObject({
        prompts: [
          {
            projectId: "proj_b",
            prompt: {
              text: "@project:proj_b review",
              mentions: [
                {
                  from: 0,
                  to: 15,
                  kind: "project",
                  projectId: "proj_b",
                  label: "Beta",
                },
              ],
              attachments: [attachment],
            },
          },
        ],
      });
    },
  );

  it("rejects malformed mentions before saving a starred prompt", async () => {
    const { call } = await setup([]);
    for (const mention of [
      { from: 0, to: 4, kind: "project", label: "Project" },
      {
        from: 0,
        to: 99,
        kind: "project",
        projectId: "proj_a",
        label: "Project",
      },
    ]) {
      await expect(
        call("star", { prompt: { text: "test", mentions: [mention] } }),
      ).rejects.toThrow();
    }
    await expect(call("search", { ...GLOBAL, query: "" })).resolves.toEqual({
      prompts: [],
      loading: false,
      historyError: null,
    });
  });

  it("matches every word inside one prompt word and highlights it", async () => {
    const { call } = await setup([
      entry("h1", 1, "fix the timeline cache"),
      entry("h2", 2, "timeline only"),
      entry("h3", 3, "unrelated prompt"),
      entry("h4", 4, "the main line can catch errors"),
    ]);

    const result = (await call("search", {
      ...GLOBAL,
      query: "tmln cach",
    })) as {
      prompts: {
        id: string;
        snippet: { text: string; highlights: number[][] };
      }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["h1"]);
    expect(result.prompts[0]?.snippet.highlights).toEqual([
      [8, 9],
      [10, 11],
      [12, 13],
      [14, 15],
      [17, 21],
    ]);
  });

  it("ignores case and never matches letters scattered across words", async () => {
    const { call } = await setup([
      entry("h1", 1, "Secret questions are rejected because the current shell"),
      entry("h2", 2, "please squash these commits"),
      entry("h3", 3, "Squashed before merging"),
    ]);

    const result = (await call("search", { ...GLOBAL, query: "Squash" })) as {
      prompts: { id: string }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["h3", "h2"]);
  });

  it("ranks a search as one list by prefix, then match quality, then relevance", async () => {
    const { call } = await setup([
      entry("h1", 1, "deploy the preview"),
      entry("h2", 2, "delete old preview logs yearly"),
      entry("h3", 3, "Deploy later"),
      entry("h4", 4, "please deploy the docs"),
      entry("h5", 5, "now deploy staging"),
      entry("h6", 6, "redeploy the api"),
    ]);
    await call("star", { prompt: draft("please deploy the docs") });
    await call("star", { prompt: draft("deploy staging") });

    const result = (await call("search", { ...GLOBAL, query: "deploy" })) as {
      prompts: { kind: string; prompt: { text: string } }[];
    };

    expect(result.prompts.map((row) => [row.kind, row.prompt.text])).toEqual([
      ["starred", "deploy staging"],
      ["recent", "Deploy later"],
      ["recent", "deploy the preview"],
      ["starred", "please deploy the docs"],
      ["recent", "now deploy staging"],
      ["recent", "redeploy the api"],
    ]);
  });

  it("searches all history, beyond the newest page", async () => {
    const { call, list } = await setup([
      entry("old", 1, "migrate the billing tables"),
      ...Array.from({ length: 1200 }, (_, index) =>
        entry(`new-${index}`, 10 + index, `recent prompt ${index}`),
      ),
    ]);

    const result = (await call("search", {
      ...GLOBAL,
      query: "mgrt blng",
    })) as {
      prompts: { id: string }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["old"]);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("lists the 30 newest prompts without a query", async () => {
    const { call } = await setup(
      Array.from({ length: 1200 }, (_, index) =>
        entry(`h${index}`, index, `prompt number ${index}`),
      ),
    );

    const result = (await call("search", { ...GLOBAL, query: "" })) as {
      prompts: { id: string }[];
    };

    expect(result.prompts).toHaveLength(30);
    expect(result.prompts[0]?.id).toBe("h1199");
  });

  it("finds a word typed with one typo and highlights it", async () => {
    const { call } = await setup([
      entry("h1", 1, "please deploy the docs"),
      entry("h2", 2, "unrelated prompt"),
    ]);

    const result = (await call("search", { ...GLOBAL, query: "dpeloy" })) as {
      prompts: { id: string; snippet: { highlights: number[][] } }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["h1"]);
    expect(result.prompts[0]?.snippet.highlights).toEqual([[7, 13]]);
  });

  it("ranks an exact word above newer partial matches", async () => {
    const { call } = await setup([
      entry("h1", 1, "write a test first"),
      entry("h2", 2, "run the tests"),
      entry("h3", 3, "update the attestation"),
    ]);

    const result = (await call("search", { ...GLOBAL, query: "test" })) as {
      prompts: { id: string }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["h1", "h2", "h3"]);
  });

  it("ranks prompts of the searching composer's kind first within a match type", async () => {
    const { call } = await setup([
      entry("start", 1, "investigate the flaky login test", {
        scope: "project",
      }),
      entry("follow", 2, "the login test is still flaky"),
    ]);
    const search = async (composer: "new-thread" | "follow-up") =>
      (
        (await call("search", { ...GLOBAL, composer, query: "flaky" })) as {
          prompts: { id: string }[];
        }
      ).prompts.map((row) => row.id);

    expect(await search("new-thread")).toEqual(["start", "follow"]);
    expect(await search("follow-up")).toEqual(["follow", "start"]);
  });

  it("weighs how often a word appears against how old the prompt is", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.UTC(2026, 9, 8);
    vi.setSystemTime(now);
    const day = 86_400_000;
    const { call } = await setup([
      entry("old", now - 30 * day, "we should ship ship ship it"),
      entry("new", now, "can you ship it"),
      entry("day", now - day, "time to ship the ship"),
    ]);

    const result = (await call("search", { ...GLOBAL, query: "ship" })) as {
      prompts: { id: string }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["day", "new", "old"]);
  });

  it("adds new prompts on later searches and keeps prompts core no longer returns", async () => {
    const { call, history, list } = await setup([
      entry("h1", 1, "first prompt"),
    ]);
    await call("search", { ...GLOBAL, query: "" });
    history.push(entry("h2", 2, "second prompt"));
    history.splice(0, 1);
    list.mockClear();

    const result = (await call("search", { ...GLOBAL, query: "" })) as {
      prompts: { id: string }[];
    };

    expect(result.prompts.map((row) => row.id)).toEqual(["h2", "h1"]);
    expect(list).toHaveBeenCalledOnce();
  });

  it("scopes history to the thread or project and skips a missing target", async () => {
    const { call, list } = await setup([
      entry("h1", 1, "in thread a", { threadId: "thr_a" }),
      entry("h2", 2, "in thread b", { threadId: "thr_b" }),
    ]);

    const thread = (await call("search", {
      query: "",
      scope: "thread",
      projectId: "proj_a",
      threadId: "thr_b",
      composer: "follow-up",
    })) as { prompts: { id: string }[] };
    expect(thread.prompts.map((row) => row.id)).toEqual(["h2"]);

    list.mockClear();
    const missing = (await call("search", {
      query: "",
      scope: "project",
      projectId: null,
      threadId: null,
      composer: "new-thread",
    })) as { prompts: unknown[] };
    expect(missing.prompts).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it("dedupes starred prompts by text and orders them by last use", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const { call } = await setup([]);
    const first = (await call("star", {
      prompt: draft("first prompt"),
    })) as { id: string };
    vi.setSystemTime(2_000);
    const second = (await call("star", { prompt: draft("second prompt") })) as {
      id: string;
    };
    const duplicate = (await call("star", {
      prompt: draft("first prompt"),
    })) as { id: string };
    expect(duplicate.id).toBe(first.id);

    vi.setSystemTime(3_000);
    await call("markUsed", { id: first.id });
    const listed = (await call("search", { ...GLOBAL, query: "" })) as {
      prompts: { id: string; prompt: unknown }[];
    };
    expect(listed.prompts.map((row) => row.id)).toEqual([first.id, second.id]);
    expect(listed.prompts[0]?.prompt).toEqual(draft("first prompt"));

    await expect(call("unstar", { id: second.id })).resolves.toEqual({
      unstarred: true,
    });
    await expect(call("unstar", { id: second.id })).resolves.toEqual({
      unstarred: false,
    });
  });

  it("answers the usage calls of older clients with null", async () => {
    const { call } = await setup([]);
    await expect(call("recordInsertion", null)).resolves.toBeNull();
    await expect(call("markUsed", { id: "missing" })).resolves.toBeNull();
  });

  it("rejects saving a prompt with no text", async () => {
    const { call } = await setup([]);
    await expect(call("star", { prompt: draft("   ") })).rejects.toThrow(
      "A starred prompt needs some text.",
    );
  });

  it("manages starred prompts and searches from the CLI", async () => {
    const { harness } = await setup([entry("h1", 1, "deploy the preview")]);

    const starred = await harness.behavior.runCli([
      "star",
      "review",
      "this",
      "diff",
      "--title",
      "Review",
      "--json",
    ]);
    expect(starred.exitCode).toBe(0);
    const { id } = JSON.parse(starred.stdout ?? "") as { id: string };

    const list = await harness.behavior.runCli(["list"]);
    expect(list.stdout).toBe(`${id}  Review — review this diff`);

    const search = await harness.behavior.runCli([
      "search",
      "deploy",
      "--json",
    ]);
    expect(JSON.parse(search.stdout ?? "")).toEqual({
      prompts: [expect.objectContaining({ kind: "recent", id: "h1" })],
      loading: false,
      historyError: null,
    });

    await expect(
      harness.behavior.runCli(["unstar", id]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: `Unstarred ${id}`,
    });
    await expect(
      harness.behavior.runCli(["unstar", id]),
    ).resolves.toMatchObject({
      exitCode: 1,
    });
  });
});
