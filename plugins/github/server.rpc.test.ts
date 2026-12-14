import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server";
import { installFakeGh } from "./testing/fake-gh";

let binDir: string;
let callLog: string;
let restoreEnv: () => void;

function ghCalls(): string[] {
  if (!existsSync(callLog)) return [];
  return readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean);
}

beforeEach(() => {
  binDir = mkdtempSync(join(tmpdir(), "bb-github-rpc-"));
  callLog = join(binDir, "gh-calls.log");
  const openIssue = [
    {
      number: 7,
      title: "Cache mutations",
      state: "OPEN",
      author: { login: "alice", id: "user-alice" },
      labels: { nodes: [{ name: "bug" }, { name: "old" }] },
      assignees: { nodes: [{ login: "octocat" }] },
      url: "https://github.com/acme/widgets/issues/7",
      body: "Keep the cache synchronized.",
      updatedAt: "2026-08-19T12:00:00Z",
    },
  ];
  const openPull = [
    {
      number: 42,
      title: "Normalize pull details",
      state: "OPEN",
      author: { login: "bob", id: "user-bob" },
      labels: { nodes: [{ name: "enhancement" }] },
      assignees: { nodes: [] },
      url: "https://github.com/acme/widgets/pull/42",
      body: "Normalize every GitHub shape.",
      updatedAt: "2026-08-19T13:00:00Z",
    },
  ];
  const lists = JSON.stringify({
    data: {
      repository: {
        hasIssuesEnabled: true,
        openIssues: { nodes: openIssue },
        closedIssues: { nodes: [] },
        openPrs: { nodes: openPull },
        closedPrs: { nodes: [] },
      },
    },
  });
  const issueDetail = JSON.stringify({
    number: 7,
    title: "Cache mutations",
    state: "OPEN",
    author: { login: "alice" },
    labels: [{ name: "bug" }],
    assignees: [{ login: "octocat" }],
    url: "https://github.com/acme/widgets/issues/7",
    body: "Live issue body.",
    updatedAt: "2026-08-19T12:00:00Z",
    comments: [],
  });
  const pullDetail = JSON.stringify({
    number: 42,
    title: "Normalize pull details",
    state: "OPEN",
    isDraft: true,
    author: { login: "bob" },
    body: "Pull body.",
    url: "https://github.com/acme/widgets/pull/42",
    createdAt: "2026-08-18T12:00:00Z",
    updatedAt: "2026-08-19T13:00:00Z",
    baseRefName: "main",
    headRefName: "feature",
    additions: 12,
    deletions: 3,
    labels: [{ name: "enhancement" }],
    assignees: [{ login: "octocat" }],
    reviewDecision: "REVIEW_REQUIRED",
    mergeStateStatus: "BLOCKED",
    reviewRequests: [{ login: "reviewer" }, { name: "core-team" }],
    statusCheckRollup: [
      {
        name: "build",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        detailsUrl: "https://ci.example/build",
      },
      {
        context: "legacy",
        state: "FAILURE",
        targetUrl: "https://ci.example/legacy",
      },
      { name: "queued", status: "QUEUED" },
      { name: "skipped", status: "COMPLETED", conclusion: "SKIPPED" },
    ],
    comments: [
      {
        author: { login: "commenter" },
        body: "Conversation comment",
        createdAt: "2026-08-19T14:00:00Z",
      },
    ],
    reviews: [
      {
        author: { login: "reviewer" },
        state: "CHANGES_REQUESTED",
        body: "Please fix this.",
        submittedAt: "2026-08-19T15:00:00Z",
      },
    ],
  });
  const reviewComments = JSON.stringify([
    [
      {
        id: 100,
        path: "src/index.ts",
        line: 9,
        diff_hunk: "@@ -1 +1 @@",
        body: "Root comment",
        created_at: "2026-08-19T16:00:00Z",
        user: { login: "reviewer" },
      },
      {
        id: 101,
        in_reply_to_id: 100,
        body: "Reply",
        created_at: "2026-08-19T16:05:00Z",
        user: { login: "bob" },
      },
    ],
    [
      {
        id: 102,
        path: "src/other.ts",
        original_line: 4,
        body: "Second thread",
        created_at: "2026-08-19T17:00:00Z",
        user: { login: "reviewer" },
      },
    ],
  ]);
  const pullFiles = JSON.stringify([
    [
      {
        filename: "src/index.ts",
        status: "modified",
        additions: 10,
        deletions: 2,
        patch: "@@ -1 +1 @@",
      },
    ],
    [
      {
        filename: "src/other.ts",
        status: "added",
        additions: 2,
        deletions: 1,
      },
    ],
  ]);

  const uncachedIssueDetail = JSON.stringify({
    number: 99,
    title: "Uncached issue",
    state: "OPEN",
    author: { login: "alice" },
    url: "https://github.com/acme/widgets/issues/99",
    body: "Live uncached issue body.",
  });
  const uncachedPullDetail = JSON.stringify({
    number: 99,
    title: "Uncached pull",
    state: "OPEN",
    author: { login: "bob" },
    url: "https://github.com/acme/widgets/pull/99",
    body: "Live uncached pull body.",
  });

  restoreEnv = installFakeGh(
    binDir,
    `const callLog = ${JSON.stringify(callLog)};
const joined = args.join(" ");
fs.appendFileSync(callLog, joined + "\\n");
const exact = {
  "--version": "gh version 2.96.0 (fake)",
  "auth status --hostname github.com --active": "authenticated",
  "api user": '{"login":"octocat"}',
  "api repos/acme/widgets/assignees?per_page=100": '[{"login":"zoe"},{"login":"alice"},{"login":""}]',
  "api repos/acme/widgets/labels?per_page=100": '[{"name":"triage"},{"name":" bug "},{"name":""}]',
  "issue view 7 -R acme/widgets --json labels": '{"labels":[{"name":"bug"},{"name":"old"}]}',
  "api --paginate --slurp repos/acme/widgets/pulls/42/comments?per_page=100": ${JSON.stringify(reviewComments)},
  "api --paginate --slurp repos/acme/widgets/pulls/42/files?per_page=100": ${JSON.stringify(pullFiles)},
};
const prefixed = [
  ["api graphql ", ${JSON.stringify(lists)}],
  ["issue view 7 -R acme/widgets --json", ${JSON.stringify(issueDetail)}],
  ["issue view 99 -R acme/widgets --json", ${JSON.stringify(uncachedIssueDetail)}],
  ["pr view 42 -R acme/widgets --json", ${JSON.stringify(pullDetail)}],
  ["pr view 99 -R acme/widgets --json", ${JSON.stringify(uncachedPullDetail)}],
  ["issue edit ", "[]"],
];
if (joined.startsWith("issue view 404 ")) {
  process.stderr.write("not found\\n");
  process.exit(1);
}
const prefixMatch = prefixed.find(([prefix]) => joined.startsWith(prefix));
out((exact[joined] ?? prefixMatch?.[1] ?? "[]") + "\\n");`,
  );
});

afterEach(() => {
  restoreEnv();
  rmSync(binDir, { recursive: true, force: true });
});

async function loadPlugin(extraRepos = "acme/widgets") {
  const host = createFakePluginHost({
    pluginId: "github",
    settings: { extraRepos },
  });
  await plugin(host.bb);
  return host;
}

describe("github plugin RPC behavior", () => {
  it("reports extraRepos entries it cannot honor instead of dropping them", async () => {
    const { harness } = await loadPlugin("acme/widgets, ACME-ORG/*, nonsense");

    await expect(harness.runCli(["repos"])).resolves.toEqual({
      exitCode: 0,
      stdout: "acme/widgets",
      stderr:
        'ignoring 2 extraRepos entries that are not "owner/repo": ACME-ORG/*, nonsense\n',
    });
    expect(harness.logEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: "warn",
          message:
            'ignoring 2 extraRepos entries that are not "owner/repo": ACME-ORG/*, nonsense',
        }),
      ]),
    );

    await harness.runCli(["repos"]);
    expect(
      harness.logEntries.filter(
        (entry) =>
          entry.level === "warn" && entry.message.includes("extraRepos"),
      ),
    ).toHaveLength(1);
  });

  it("says nothing about extraRepos when every entry is usable", async () => {
    const { harness } = await loadPlugin("acme/widgets");

    await expect(harness.runCli(["repos"])).resolves.toEqual({
      exitCode: 0,
      stdout: "acme/widgets",
      stderr: "",
    });
    expect(
      harness.logEntries.filter((entry) =>
        entry.message.includes("extraRepos"),
      ),
    ).toEqual([]);
  });

  it("rejects malformed repositories as text and JSON and lists its commands in help", async () => {
    const { harness } = await loadPlugin();

    await expect(
      harness.runCli(["issues", "bad/repo/shape"]),
    ).resolves.toMatchObject({
      exitCode: 1,
      stderr: 'Invalid repository "bad/repo/shape"; expected owner/repo.\n',
    });

    const failure = await harness.runCli([
      "issues",
      "bad/repo/shape",
      "--json",
    ]);
    expect(failure.exitCode).toBe(1);
    expect(JSON.parse(failure.stdout)).toEqual({
      ok: false,
      error: {
        code: "invalid_repository",
        message: 'Invalid repository "bad/repo/shape"; expected owner/repo.',
      },
    });

    const help = await harness.runCli(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("bb github issues");
    expect(help.stdout).toContain("bb github sync");
  });

  it("rejects a malformed repository or item number when starting work", async () => {
    const { harness } = await loadPlugin();

    for (const input of [
      { repo: "not-a-repository", number: 1 },
      { repo: "acme/widgets", number: 0 },
    ]) {
      await expect(harness.callRpc("startWork", input)).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
  });

  it("scopes a thread to every repository of its own project", async () => {
    const checkout = (name: string, remote: string) => {
      const path = join(binDir, name);
      execFileSync("git", ["init", "-q", path]);
      execFileSync("git", ["-C", path, "remote", "add", "origin", remote]);
      return { type: "local_path", hostId: "host-server", path };
    };
    const shared = checkout("shared", "git@github.com:acme/widgets.git");
    const host = createFakePluginHost({
      pluginId: "github",
      settings: { extraRepos: "acme/extra" },
      sdk: {
        system: { config: async () => ({ primaryHostId: "host-server" }) },
        projects: {
          list: async () => [
            { id: "proj-first", sources: [shared] },
            {
              id: "proj-second",
              sources: [
                shared,
                checkout("gadgets", "https://github.com/acme/gadgets.git"),
              ],
            },
          ],
        },
        threads: {
          get: async ({ threadId }: { threadId: string }) => ({
            id: threadId,
            projectId: threadId === "thr-second" ? "proj-second" : "proj-none",
          }),
        },
      },
    });
    await plugin(host.bb);

    await expect(
      host.harness.callRpc("threadRepos", { threadId: "thr-second" }),
    ).resolves.toEqual({ repos: ["acme/widgets", "acme/gadgets"] });
    await expect(
      host.harness.callRpc("threadRepos", { threadId: "thr-none" }),
    ).resolves.toEqual({ repos: [] });
  });

  describe("projects with checkouts on other machines", () => {
    const serverCheckout = (name: string, remote: string | null) => {
      const path = join(binDir, name);
      execFileSync("git", ["init", "-q", path]);
      if (remote !== null) {
        execFileSync("git", ["-C", path, "remote", "add", "origin", remote]);
      }
      return { type: "local_path", hostId: "host-server", path };
    };
    const laptopCheckout = (path = join(binDir, "only-on-the-laptop")) => ({
      type: "local_path",
      hostId: "host-laptop",
      path,
    });
    const trackedRepos = async (projects: unknown[]) => {
      const host = createFakePluginHost({
        pluginId: "github",
        sdk: {
          system: { config: async () => ({ primaryHostId: "host-server" }) },
          projects: { list: async () => projects },
          threads: {
            get: async ({ threadId }: { threadId: string }) => ({
              id: threadId,
              projectId: "proj-laptop",
            }),
          },
        },
      });
      await plugin(host.bb);
      const status = await host.harness.callRpc("status", null);
      const thread = await host.harness.callRpc("threadRepos", {
        threadId: "thr-laptop",
      });
      return {
        repos: z
          .object({
            repos: z.array(
              z.object({ repo: z.string(), projectId: z.string().nullable() }),
            ),
          })
          .parse(status).repos,
        laptopThread: z.object({ repos: z.array(z.string()) }).parse(thread)
          .repos,
      };
    };

    it("tracks the Git remote that bb stores for the project", async () => {
      await expect(
        trackedRepos([
          {
            id: "proj-laptop",
            gitRemoteUrl: "https://github.com/acme/widgets.git",
            sources: [laptopCheckout()],
          },
          {
            id: "proj-gitlab",
            gitRemoteUrl: "https://gitlab.com/acme/other.git",
            sources: [laptopCheckout()],
          },
          {
            id: "proj-lookalike",
            gitRemoteUrl: "https://notgithub.com/acme/lookalike.git",
            sources: [laptopCheckout()],
          },
          {
            id: "proj-plain",
            gitRemoteUrl: null,
            sources: [laptopCheckout()],
          },
        ]),
      ).resolves.toEqual({
        repos: [{ repo: "acme/widgets", projectId: "proj-laptop" }],
        laptopThread: ["acme/widgets"],
      });
    });

    it("keeps a repository with the project that has it on the server machine", async () => {
      await expect(
        trackedRepos([
          {
            id: "proj-laptop",
            gitRemoteUrl: "https://github.com/acme/widgets.git",
            sources: [laptopCheckout()],
          },
          {
            id: "proj-server",
            gitRemoteUrl: "https://github.com/acme/widgets.git",
            sources: [
              serverCheckout("widgets", "git@github.com:acme/widgets.git"),
            ],
          },
        ]),
      ).resolves.toEqual({
        repos: [{ repo: "acme/widgets", projectId: "proj-server" }],
        laptopThread: ["acme/widgets"],
      });
    });

    it("does not go back to a stored remote that the server checkout has left", async () => {
      await expect(
        trackedRepos([
          {
            id: "proj-moved",
            gitRemoteUrl: "https://github.com/acme/old.git",
            sources: [
              laptopCheckout(),
              serverCheckout("moved", "https://gitlab.com/acme/new.git"),
            ],
          },
          {
            id: "proj-detached",
            gitRemoteUrl: "https://github.com/acme/old.git",
            sources: [serverCheckout("detached", null)],
          },
        ]),
      ).resolves.toEqual({ repos: [], laptopThread: [] });
    });

    it("does not read another machine's path on the server machine", async () => {
      const samePath = serverCheckout(
        "same-path",
        "git@github.com:acme/unrelated.git",
      ).path;

      await expect(
        trackedRepos([
          {
            id: "proj-laptop",
            gitRemoteUrl: "https://github.com/acme/widgets.git",
            sources: [laptopCheckout(samePath)],
          },
        ]),
      ).resolves.toEqual({
        repos: [{ repo: "acme/widgets", projectId: "proj-laptop" }],
        laptopThread: ["acme/widgets"],
      });
    });
  });

  it("finds a thread's pull request in the environments it works in when it has none of its own", async () => {
    const rowsByEnvironment: Record<string, unknown> = {
      env_absent: { outcome: "absent" },
      env_made: {
        outcome: "available",
        pullRequest: { url: "https://github.com/acme/widgets/pull/42" },
      },
      env_own: { outcome: "absent" },
    };
    const requestedKeys: string[][] = [];
    const host = createFakePluginHost({
      pluginId: "github",
      settings: { extraRepos: "acme/widgets" },
      sdk: {
        threads: {
          get: async ({ threadId }: { threadId: string }) =>
            makeThreadResponse({
              id: threadId,
              environmentId: threadId === "thr-harness" ? null : "env_own",
              workEnvironmentIds: ["env_absent", "env_made"],
            }),
        },
        plugins: {
          async callRpc<TOutput>(args: {
            input?: unknown;
            outputSchema: { parse(value: unknown): TOutput };
          }): Promise<TOutput> {
            const { keys } = args.input as { keys: string[] };
            requestedKeys.push(keys);
            return args.outputSchema.parse(
              Object.fromEntries(
                keys.map((key) => [key, rowsByEnvironment[key]]),
              ),
            );
          },
        },
      },
    });
    await plugin(host.bb);

    await expect(
      host.harness.callRpc("pullForThread", { threadId: "thr-harness" }),
    ).resolves.toEqual({
      pull: { repo: "acme/widgets", number: 42, environmentId: "env_made" },
    });
    await expect(
      host.harness.callRpc("pullForThread", { threadId: "thr-own" }),
    ).resolves.toEqual({ pull: null });
    expect(requestedKeys).toEqual([["env_absent", "env_made"], ["env_own"]]);
  });

  it("reports repositories, cached rows, and sync counts as JSON", async () => {
    const { harness } = await loadPlugin();

    const repos = await harness.runCli(["repos", "--json"]);
    expect(repos.exitCode).toBe(0);
    expect(JSON.parse(repos.stdout)).toEqual({
      ok: true,
      repos: [{ repo: "acme/widgets", projectId: null }],
      ignoredExtraRepos: [],
    });

    const sync = await harness.runCli(["sync", "--json"]);
    expect(sync.exitCode).toBe(0);
    expect(JSON.parse(sync.stdout)).toEqual({ ok: true, repos: 1, items: 2 });

    const issues = await harness.runCli(["issues", "acme/widgets", "--json"]);
    expect(issues.exitCode).toBe(0);
    const payload = JSON.parse(issues.stdout);
    expect(payload).toMatchObject({
      ok: true,
      items: [
        {
          repo: "acme/widgets",
          number: 7,
          kind: "issue",
          state: "OPEN",
          title: "Cache mutations",
          labels: ["bug", "old"],
        },
      ],
    });
    expect(payload.items[0]).not.toHaveProperty("body");
  });

  it("syncs, filters, mutates, and exposes the same cached issue across surfaces", async () => {
    const { harness } = await loadPlugin();

    await expect(harness.callRpc("refresh")).resolves.toEqual({
      repos: 1,
      items: 2,
    });
    await expect(
      harness.callRpc("listItems", {
        kind: "issue",
        state: "open",
        mine: true,
        query: "#7",
      }),
    ).resolves.toMatchObject({
      items: [
        {
          repo: "acme/widgets",
          number: 7,
          kind: "issue",
          labels: ["bug", "old"],
          assignees: ["octocat"],
        },
      ],
    });

    await expect(
      harness.callRpc("setAssignees", {
        repo: "acme/widgets",
        number: 7,
        assignees: ["octocat", "hubot", "hubot"],
      }),
    ).resolves.toEqual({
      ok: true,
      assignees: ["octocat", "hubot"],
    });
    await expect(
      harness.callRpc("setLabels", {
        repo: "acme/widgets",
        number: 7,
        labels: ["bug", "feature", "feature", " "],
      }),
    ).resolves.toEqual({ ok: true, labels: ["bug", "feature"] });

    expect(ghCalls()).toEqual(
      expect.arrayContaining([
        "issue edit 7 -R acme/widgets --add-assignee hubot",
        "issue edit 7 -R acme/widgets --add-label feature --remove-label old",
      ]),
    );
    await expect(
      harness.callRpc("listItems", { kind: "issue" }),
    ).resolves.toMatchObject({
      items: [
        {
          number: 7,
          labels: ["bug", "feature"],
          assignees: ["octocat", "hubot"],
        },
      ],
    });

    await expect(harness.runCli(["issues", "acme/widgets"])).resolves.toEqual({
      exitCode: 0,
      stdout: "acme/widgets#7\t[OPEN]\tCache mutations",
      stderr: "",
    });
    const issueProvider = harness.registrations.mentionProviders.find(
      (provider) => provider.id === "issue",
    );
    if (issueProvider === undefined) {
      throw new Error("GitHub issue mention provider was not registered");
    }
    expect(
      issueProvider.search({
        query: "cache",
        trigger: "@",
        projectId: "project-1",
        threadId: "thread-1",
        experimental_signal: new AbortController().signal,
      }),
    ).toEqual([
      {
        id: "acme/widgets#7",
        title: "#7 Cache mutations",
        subtitle: "acme/widgets",
      },
    ]);
    const callsBeforeCachedResolve = ghCalls().length;
    await expect(
      issueProvider.resolve("acme/widgets#7"),
    ).resolves.toMatchObject({
      context: expect.stringContaining("Keep the cache synchronized."),
    });
    const prProvider = harness.registrations.mentionProviders.find(
      (provider) => provider.id === "pr",
    );
    if (prProvider === undefined) {
      throw new Error("GitHub PR mention provider was not registered");
    }
    await expect(prProvider.resolve("acme/widgets#42")).resolves.toMatchObject({
      context: expect.stringContaining("Normalize every GitHub shape."),
    });
    expect(ghCalls().slice(callsBeforeCachedResolve)).toEqual([]);

    await expect(
      issueProvider.resolve("acme/widgets#99"),
    ).resolves.toMatchObject({
      context: expect.stringContaining("Live uncached issue body."),
    });
    await expect(prProvider.resolve("acme/widgets#99")).resolves.toMatchObject({
      context: expect.stringContaining("Live uncached pull body."),
    });
    await expect(issueProvider.resolve("acme/widgets#404")).rejects.toThrow();
    expect(ghCalls().slice(callsBeforeCachedResolve)).toEqual([
      "issue view 99 -R acme/widgets --json number,title,body,state,author,url",
      "pr view 99 -R acme/widgets --json number,title,body,state,author,url",
      "issue view 404 -R acme/widgets --json number,title,body,state,author,url",
    ]);
    expect(
      harness.realtimeSignals.filter(
        (signal) => signal.channel === "data-changed",
      ),
    ).toHaveLength(3);
  });

  it("normalizes draft state, checks, review threads, and paginated files", async () => {
    const { harness } = await loadPlugin();

    await expect(
      harness.callRpc("getPull", { repo: "acme/widgets", number: 42 }),
    ).resolves.toMatchObject({
      pull: {
        repo: "acme/widgets",
        number: 42,
        state: "DRAFT",
        changedFiles: 2,
        reviewRequests: ["reviewer", "core-team"],
        checks: [
          { name: "build", status: "success" },
          { name: "legacy", status: "failure" },
          { name: "queued", status: "pending" },
          { name: "skipped", status: "neutral" },
        ],
        reviewThreads: [
          {
            path: "src/index.ts",
            line: 9,
            comments: [
              { author: "reviewer", body: "Root comment" },
              { author: "bob", body: "Reply" },
            ],
          },
          {
            path: "src/other.ts",
            line: 4,
            comments: [{ author: "reviewer", body: "Second thread" }],
          },
        ],
        files: [
          {
            path: "src/index.ts",
            status: "modified",
            patch: "@@ -1 +1 @@",
          },
          { path: "src/other.ts", status: "added", patch: null },
        ],
      },
    });
  });
});
