import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

interface ItemSpec {
  number: number;
  state?: "OPEN" | "CLOSED" | "MERGED";
  updatedAt?: string;
}

const upstream = vi.hoisted(() => ({
  hasIssuesEnabled: true,
  openIssues: [] as ItemSpec[],
  closedIssues: [] as ItemSpec[],
  openPrs: [] as ItemSpec[],
  closedPrs: [] as ItemSpec[],
  assignees: [] as string[],
  labels: [] as string[],
  queries: [] as Array<{ query: string; after: string | null }>,
  restCalls: [] as string[],
  failOnCursor: null as string | null,
  customOpenPage: null as ((after: string) => unknown) | null,
}));

vi.mock("@get-bb/plugin-sdk/process", () => ({
  experimental_execHostFileCallback(
    file: string,
    args: string[],
    _options: object,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) {
    if (file !== "gh") throw new Error(`Unexpected executable: ${file}`);
    if (args[0] === "--version" || args[0] === "auth") {
      return callback(null, "ok", "");
    }
    if (args[0] === "api" && args[1] !== "graphql") {
      const path = args[1] ?? "";
      upstream.restCalls.push(path);
      const url = new URL(`https://api.github.com/${path}`);
      const page = Number(url.searchParams.get("page") ?? "1");
      const perPage = Number(url.searchParams.get("per_page") ?? "100");
      const start = (page - 1) * perPage;
      if (url.pathname.endsWith("/assignees")) {
        const slice = upstream.assignees
          .slice(start, start + perPage)
          .map((login) => ({ login }));
        return callback(null, JSON.stringify(slice), "");
      }
      if (url.pathname.endsWith("/labels")) {
        const slice = upstream.labels
          .slice(start, start + perPage)
          .map((name) => ({ name }));
        return callback(null, JSON.stringify(slice), "");
      }
      return callback(new Error(`Unexpected REST path: ${path}`), "", "");
    }
    if (args[1] !== "graphql") {
      return callback(
        new Error(`Unexpected command: ${args.join(" ")}`),
        "",
        "",
      );
    }
    const argValue = (prefix: string) =>
      args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) ?? null;
    const query = argValue("query=") ?? "";
    const after = argValue("after=");
    upstream.queries.push({ query, after });
    if (after !== null && upstream.failOnCursor === after) {
      return callback(new Error(`failed at cursor ${after}`), "", "api error");
    }
    const makeNode = (kind: "issue" | "pr", entry: ItemSpec) => ({
      number: entry.number,
      state: entry.state ?? "OPEN",
      title: `${kind} ${entry.number}`,
      author: { login: "alice", id: "user-alice" },
      labels: { nodes: [] },
      assignees: { nodes: [] },
      body: "",
      url: `https://github.com/acme/one/${kind === "issue" ? "issues" : "pull"}/${entry.number}`,
      updatedAt: entry.updatedAt ?? "2026-09-10T00:00:00Z",
    });
    const slicePage = (
      items: ItemSpec[],
      kind: "issue" | "pr",
      prefix: string,
      size: number,
      cursor: string | null,
    ) => {
      const start = cursor === null ? 0 : Number(cursor.split(":")[1] ?? "0");
      const pageItems = items.slice(start, start + size);
      const next = start + size;
      const hasNextPage = next < items.length;
      return {
        nodes: pageItems.map((entry) => makeNode(kind, entry)),
        pageInfo: {
          hasNextPage,
          endCursor: hasNextPage ? `${prefix}:${next}` : null,
        },
      };
    };
    if (query.includes("query RepositoryLists(")) {
      return callback(
        null,
        JSON.stringify({
          data: {
            repository: {
              hasIssuesEnabled: upstream.hasIssuesEnabled,
              openIssues: slicePage(
                upstream.openIssues,
                "issue",
                "issue",
                100,
                null,
              ),
              closedIssues: {
                nodes: upstream.closedIssues
                  .slice(0, 50)
                  .map((entry) =>
                    makeNode("issue", { ...entry, state: "CLOSED" }),
                  ),
              },
              openPrs: slicePage(upstream.openPrs, "pr", "pr", 50, null),
              closedPrs: {
                nodes: upstream.closedPrs.slice(0, 30).map((entry) =>
                  makeNode("pr", {
                    ...entry,
                    state: entry.state ?? "CLOSED",
                  }),
                ),
              },
            },
          },
        }),
        "",
      );
    }
    if (query.includes("query OpenPage(") && after !== null) {
      if (upstream.customOpenPage !== null) {
        return callback(
          null,
          JSON.stringify(upstream.customOpenPage(after)),
          "",
        );
      }
      const page = query.includes("page: issues(")
        ? slicePage(upstream.openIssues, "issue", "issue", 100, after)
        : slicePage(upstream.openPrs, "pr", "pr", 50, after);
      return callback(
        null,
        JSON.stringify({ data: { repository: { page } } }),
        "",
      );
    }
    return callback(new Error(`Unexpected query: ${query}`), "", "");
  },
}));

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

function makeOpenRange(count: number): ItemSpec[] {
  return Array.from({ length: count }, (_, index) => ({
    number: count - index,
    updatedAt: `2026-09-10T00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}Z`,
  }));
}

beforeEach(() => {
  upstream.hasIssuesEnabled = true;
  upstream.openIssues = [];
  upstream.closedIssues = [];
  upstream.openPrs = [];
  upstream.closedPrs = [];
  upstream.assignees = [];
  upstream.labels = [];
  upstream.queries = [];
  upstream.restCalls = [];
  upstream.failOnCursor = null;
  upstream.customOpenPage = null;
});

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

async function start() {
  const host = createFakePluginHost({
    pluginId: "github",
    settings: { extraRepos: "acme/one" },
    sdk: { projects: { list: async () => [] } },
  });
  hosts.push(host);
  await plugin(host.bb);
  return host;
}

it("fetches all open issues and open PRs across pages and retains older cached issues when newer ones arrive", async () => {
  upstream.openIssues = makeOpenRange(101);
  upstream.openPrs = makeOpenRange(65);
  upstream.closedIssues = [{ number: 500, state: "CLOSED" }];
  upstream.closedPrs = [{ number: 600, state: "MERGED" }];
  const { harness } = await start();

  expect(await harness.behavior.callRpc("refresh")).toEqual({
    repos: 1,
    items: 168,
  });

  const issues = (await harness.behavior.callRpc("listItems", {
    kind: "issue",
    state: "open",
  })) as { items: Array<{ number: number }> };
  expect(issues.items).toHaveLength(101);
  expect(issues.items.some((item) => item.number === 1)).toBe(true);

  const prs = (await harness.behavior.callRpc("listItems", {
    kind: "pr",
    state: "open",
  })) as { items: Array<{ number: number }> };
  expect(prs.items).toHaveLength(65);
  expect(prs.items.some((item) => item.number === 1)).toBe(true);

  upstream.openIssues = [
    { number: 202, updatedAt: "2026-09-11T00:00:00Z" },
    { number: 201, updatedAt: "2026-09-11T00:00:00Z" },
    ...upstream.openIssues,
  ];
  await harness.behavior.callRpc("refresh");
  const afterResync = (await harness.behavior.callRpc("listItems", {
    kind: "issue",
    state: "open",
  })) as { items: Array<{ number: number }> };
  expect(afterResync.items).toHaveLength(103);
  expect(afterResync.items.some((item) => item.number === 1)).toBe(true);
});

it("uses a single GraphQL request for empty and single-page repositories and skips open issue pages when issues are disabled", async () => {
  const { harness } = await start();

  expect(await harness.behavior.callRpc("refresh")).toEqual({
    repos: 1,
    items: 0,
  });
  expect(upstream.queries).toHaveLength(1);

  upstream.queries = [];
  upstream.openIssues = makeOpenRange(100);
  upstream.openPrs = makeOpenRange(50);
  expect(await harness.behavior.callRpc("refresh")).toEqual({
    repos: 1,
    items: 150,
  });
  expect(upstream.queries).toHaveLength(1);

  upstream.queries = [];
  upstream.hasIssuesEnabled = false;
  upstream.openIssues = makeOpenRange(150);
  upstream.openPrs = makeOpenRange(60);
  expect(await harness.behavior.callRpc("refresh")).toEqual({
    repos: 1,
    items: 60,
  });
  expect(upstream.queries).toHaveLength(2);
  expect(
    upstream.queries.some((entry) => entry.query.includes("page: issues(")),
  ).toBe(false);
});

it("caps open issue and open PR pagination at 10 pages each and logs once per truncated list", async () => {
  upstream.openIssues = makeOpenRange(1150);
  upstream.openPrs = makeOpenRange(575);
  const { harness } = await start();

  expect(await harness.behavior.callRpc("refresh")).toEqual({
    repos: 1,
    items: 1500,
  });
  expect(upstream.queries).toHaveLength(19);
  const warnings = harness.logEntries.filter(
    (entry) =>
      entry.level === "warn" && entry.message.includes("keeping the newest"),
  );
  expect(warnings).toHaveLength(2);

  await harness.behavior.callRpc("refresh");
  expect(
    harness.logEntries.filter(
      (entry) =>
        entry.level === "warn" && entry.message.includes("keeping the newest"),
    ),
  ).toHaveLength(2);
});

it.each([
  [
    "process error",
    () => {
      upstream.failOnCursor = "issue:100";
    },
  ],
  [
    "GraphQL error",
    () => {
      upstream.customOpenPage = () => ({
        data: {
          repository: {
            page: {
              nodes: [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        },
        errors: [{ message: "rate limit" }],
      });
    },
  ],
  [
    "null repository",
    () => {
      upstream.customOpenPage = () => ({ data: { repository: null } });
    },
  ],
  [
    "missing endCursor when hasNextPage is true",
    () => {
      upstream.customOpenPage = () => ({
        data: {
          repository: {
            page: {
              nodes: [],
              pageInfo: { hasNextPage: true, endCursor: null },
            },
          },
        },
      });
    },
  ],
  [
    "repeated endCursor",
    () => {
      upstream.customOpenPage = (after) => ({
        data: {
          repository: {
            page: {
              nodes: [],
              pageInfo: { hasNextPage: true, endCursor: after },
            },
          },
        },
      });
    },
  ],
])(
  "retains cached rows and cursor when a follow-up page fails with %s",
  async (_label, injectFailure) => {
    upstream.openIssues = makeOpenRange(2);
    const { harness, bb } = await start();
    await harness.behavior.callRpc("refresh");
    const cachedBefore = await harness.behavior.callRpc("listItems", {});
    const cursorBefore = await bb.storage.kv.get("sync-cursor");

    upstream.openIssues = makeOpenRange(150);
    injectFailure();
    await expect(harness.behavior.callRpc("refresh")).rejects.toThrow();

    expect(await harness.behavior.callRpc("listItems", {})).toEqual(
      cachedBefore,
    );
    expect(await bb.storage.kv.get("sync-cursor")).toEqual(cursorBefore);
  },
);

it("deduplicates items that appear in both open and closed lists during pagination", async () => {
  upstream.openIssues = makeOpenRange(120);
  upstream.closedIssues = [{ number: 1, state: "CLOSED" }];
  const { harness } = await start();

  expect(await harness.behavior.callRpc("refresh")).toEqual({
    repos: 1,
    items: 120,
  });
  const items = (await harness.behavior.callRpc("listItems", {
    kind: "issue",
  })) as { items: Array<{ number: number; state: string }> };
  expect(items.items.filter((entry) => entry.number === 1)).toEqual([
    expect.objectContaining({ number: 1, state: "OPEN" }),
  ]);
});

it("paginates assignable users and repository labels with a 5-page cap", async () => {
  upstream.assignees = Array.from({ length: 150 }, (_, i) => `user-${i}`);
  upstream.labels = Array.from({ length: 550 }, (_, i) => `label-${i}`);
  const { harness } = await start();

  const users = (await harness.behavior.callRpc("assignableUsers", {
    repo: "acme/one",
  })) as { users: string[] };
  expect(users.users).toHaveLength(150);
  expect(
    upstream.restCalls.filter((path) => path.includes("/assignees")),
  ).toEqual([
    "repos/acme/one/assignees?per_page=100",
    "repos/acme/one/assignees?per_page=100&page=2",
  ]);

  const labels = (await harness.behavior.callRpc("repositoryLabels", {
    repo: "acme/one",
  })) as { labels: string[] };
  expect(labels.labels).toHaveLength(500);
  expect(
    upstream.restCalls.filter((path) => path.includes("/labels")),
  ).toHaveLength(5);
});
