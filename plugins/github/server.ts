import { experimental_execHostFileCallback as execFile } from "@get-bb/plugin-sdk/process";
import {
  experimental_runVcsProcess as runVcsProcess,
  type ExperimentalVcsProcessPriority as VcsProcessPriority,
} from "@get-bb/plugin-sdk/host";
import {
  defineRpcContract,
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
  experimental_sliceUtf16Head as sliceUtf16Head,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

const SYNC_INTERVAL_MS = 15 * 60_000;
const SYNC_RETRY_MAX_MS = 5 * 60_000;
const SYNC_RETRY_BASE_MS = 30_000;
const ISSUE_PAGE = 100;
const CLOSED_ISSUE_PAGE = 50;
const PR_PAGE = 50;
const CLOSED_PR_PAGE = 30;
const MAX_OPEN_PAGES = 10;
const REST_PAGE_SIZE = 100;
const MAX_METADATA_PAGES = 5;

const GH_HINT =
  "Install the GitHub CLI (https://cli.github.com) and run `gh auth login`, " +
  "then `bb plugin reload github`.";

const repoNameSchema = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const itemNumberSchema = z.number().int().positive();
const itemInputSchema = z
  .object({ repo: repoNameSchema, number: itemNumberSchema })
  .strict();
const nonBlankStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0, "must not be blank");
const repoInfoSchema = z
  .object({ repo: repoNameSchema, projectId: z.string().nullable() })
  .strict();
const itemSchema = z
  .object({
    repo: repoNameSchema,
    number: itemNumberSchema,
    kind: z.enum(["issue", "pr"]),
    title: z.string(),
    state: z.string(),
    author: z.string(),
    labels: z.array(z.string()),
    assignees: z.array(z.string()),
    url: z.string(),
    body: z.string(),
    updatedAt: z.string(),
  })
  .strict();
const syncResultSchema = z
  .object({
    repos: z.number().int().nonnegative(),
    items: z.number().int().nonnegative(),
  })
  .strict();
const okResultSchema = z.object({ ok: z.literal(true) }).strict();
const commentSchema = z
  .object({ author: z.string(), body: z.string(), createdAt: z.string() })
  .strict();
const threadLinkSchema = z
  .object({
    kind: z.enum(["issue", "pr"]),
    repo: repoNameSchema,
    number: itemNumberSchema,
    threadId: z.string().min(1),
    createdAt: z.string(),
  })
  .strict();
const pullSchema = z
  .object({
    repo: repoNameSchema,
    number: itemNumberSchema,
    title: z.string(),
    state: z.string(),
    author: z.string(),
    body: z.string(),
    url: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    baseRefName: z.string(),
    headRefName: z.string(),
    additions: z.number().nonnegative(),
    deletions: z.number().nonnegative(),
    changedFiles: z.number().int().nonnegative(),
    labels: z.array(z.string()),
    assignees: z.array(z.string()),
    reviewDecision: z.string(),
    mergeStateStatus: z.string(),
    reviewRequests: z.array(z.string()),
    checks: z.array(
      z
        .object({
          name: z.string(),
          status: z.enum(["success", "failure", "pending", "neutral"]),
          url: z.string(),
        })
        .strict(),
    ),
    comments: z.array(commentSchema),
    reviews: z.array(
      z
        .object({
          author: z.string(),
          state: z.string(),
          body: z.string(),
          createdAt: z.string(),
        })
        .strict(),
    ),
    reviewThreads: z.array(
      z
        .object({
          path: z.string(),
          line: z.number().int().nonnegative().nullable(),
          diffHunk: z.string(),
          comments: z.array(commentSchema),
        })
        .strict(),
    ),
    files: z.array(
      z
        .object({
          path: z.string(),
          status: z.string(),
          additions: z.number().nonnegative(),
          deletions: z.number().nonnegative(),
          patch: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const githubRpcContract = defineRpcContract({
  status: {
    input: z.null(),
    output: z
      .object({
        ghOk: z.boolean(),
        ghState: z.enum(["ready", "needs_configuration", "unavailable"]),
        ghError: z.string().nullable(),
        repos: z.array(repoInfoSchema),
        lastSyncedAt: z.string().nullable(),
      })
      .strict(),
  },
  refresh: { input: z.null(), output: syncResultSchema },
  listItems: {
    input: z
      .object({
        kind: z.enum(["issue", "pr"]).optional(),
        repo: repoNameSchema.optional(),
        query: z.string().optional(),
        state: z.enum(["open", "closed"]).optional(),
        mine: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ items: z.array(itemSchema) }).strict(),
  },
  viewer: {
    input: z.null(),
    output: z.object({ login: z.string().min(1) }).strict(),
  },
  assignableUsers: {
    input: z.object({ repo: repoNameSchema }).strict(),
    output: z.object({ users: z.array(z.string().min(1)) }).strict(),
  },
  repositoryLabels: {
    input: z.object({ repo: repoNameSchema }).strict(),
    output: z.object({ labels: z.array(z.string().min(1)) }).strict(),
  },
  setIssueState: {
    input: itemInputSchema
      .extend({ state: z.enum(["open", "closed"]) })
      .strict(),
    output: okResultSchema,
  },
  setAssignees: {
    input: itemInputSchema
      .extend({ assignees: z.array(z.string().min(1)) })
      .strict(),
    output: z
      .object({ ok: z.literal(true), assignees: z.array(z.string().min(1)) })
      .strict(),
  },
  setLabels: {
    input: itemInputSchema.extend({ labels: z.array(z.string()) }).strict(),
    output: z
      .object({ ok: z.literal(true), labels: z.array(z.string().min(1)) })
      .strict(),
  },
  getIssue: {
    input: itemInputSchema,
    output: z
      .object({
        issue: z
          .object({
            repo: repoNameSchema,
            number: itemNumberSchema,
            title: z.string(),
            state: z.string(),
            author: z.string(),
            body: z.string(),
            labels: z.array(z.string()),
            assignees: z.array(z.string()),
            url: z.string(),
            updatedAt: z.string(),
            comments: z.array(commentSchema),
          })
          .strict(),
      })
      .strict(),
  },
  getPull: {
    input: itemInputSchema,
    output: z.object({ pull: pullSchema }).strict(),
  },
  commentPull: {
    input: itemInputSchema.extend({ body: nonBlankStringSchema }).strict(),
    output: okResultSchema,
  },
  threadRepos: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z.object({ repos: z.array(repoNameSchema) }).strict(),
  },
  pullForThread: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z
      .object({
        pull: z
          .object({
            repo: repoNameSchema,
            number: itemNumberSchema,
            environmentId: z.string().nullable(),
          })
          .strict()
          .nullable(),
      })
      .strict(),
  },
  commentIssue: {
    input: itemInputSchema.extend({ body: nonBlankStringSchema }).strict(),
    output: okResultSchema,
  },
  createIssue: {
    input: z
      .object({
        repo: repoNameSchema,
        title: nonBlankStringSchema,
        body: z.string().optional(),
      })
      .strict(),
    output: z
      .object({ number: itemNumberSchema.nullable(), url: z.string() })
      .strict(),
  },
  startWork: {
    input: itemInputSchema,
    output: z.object({ threadId: z.string().min(1) }).strict(),
  },
  startReview: {
    input: itemInputSchema,
    output: z.object({ threadId: z.string().min(1) }).strict(),
  },
  listLinks: {
    input: z.null(),
    output: z
      .object({ links: z.record(z.string(), z.array(threadLinkSchema)) })
      .strict(),
  },
});

type RepoInfo = z.infer<typeof repoInfoSchema>;
type CachedItem = z.infer<typeof itemSchema>;
type ThreadLink = z.infer<typeof threadLinkSchema>;

interface GhListEntry {
  number?: unknown;
  title?: unknown;
  state?: unknown;
  author?: { login?: unknown };
  labels?: Array<{ name?: unknown }>;
  assignees?: Array<{ login?: unknown }>;
  url?: unknown;
  body?: unknown;
  updatedAt?: unknown;
}

type GhRunner = (args: string[]) => Promise<string>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function needsConfiguration(message: string): Error {
  return Object.assign(new Error(message), {
    name: "NeedsConfigurationError",
  });
}

function isNeedsConfigurationError(error: unknown): error is Error {
  return error instanceof Error && error.name === "NeedsConfigurationError";
}

function ghUnavailable(message: string): Error {
  return Object.assign(new Error(message), { name: "GhUnavailableError" });
}

function isGhUnavailableError(error: unknown): error is Error {
  return error instanceof Error && error.name === "GhUnavailableError";
}

const GH_NO_CREDENTIALS = /no oauth token|not logged in/i;
const GH_HOST = "github.com";

function parseGithubRemote(url: string): string | null {
  const match = url
    .trim()
    .match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  if (match === null) return null;
  return `${match[1]}/${match[2]}`;
}

function isRepoName(value: unknown): value is string {
  return typeof value === "string" && /^[\w.-]+\/[\w.-]+$/.test(value);
}

export function parseExtraRepos(raw: string): {
  repos: string[];
  ignored: string[];
} {
  const repos: string[] = [];
  const ignored: string[] = [];
  for (const entry of raw.split(/[\s,]+/)) {
    if (entry === "") continue;
    if (isRepoName(entry)) {
      if (!repos.includes(entry)) repos.push(entry);
    } else if (!ignored.includes(entry)) {
      ignored.push(entry);
    }
  }
  return { repos, ignored };
}

function describeIgnoredExtraRepos(ignored: string[]): string {
  return (
    `ignoring ${ignored.length} extraRepos ${ignored.length === 1 ? "entry" : "entries"} ` +
    `that ${ignored.length === 1 ? "is" : "are"} not "owner/repo": ${ignored.join(", ")}`
  );
}

const environmentPullRequestUrlsSchema = z.record(
  z.string(),
  z.union([
    z.object({
      outcome: z.literal("available"),
      pullRequest: z.object({ url: z.string() }),
    }),
    z.object({ outcome: z.enum(["absent", "unavailable"]) }),
  ]),
);

function run(
  file: string,
  args: string[],
  timeoutMs = 30_000,
  priority: VcsProcessPriority = "background",
): Promise<{ stdout: string; stderr: string }> {
  return runVcsProcess(
    file === "git" ? "git" : "gh",
    args,
    () =>
      new Promise((resolve, reject) => {
        execFile(
          file,
          args,
          { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
          (error, stdout, stderr) => {
            if (error) {
              reject(
                new Error(
                  `${file} ${args.slice(0, 3).join(" ")} failed: ${
                    stderr.trim() || error.message
                  }`,
                ),
              );
            } else {
              resolve({ stdout, stderr });
            }
          },
        );
      }),
    { priority },
  );
}

export function parsePaginatedGhApi(raw: string): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("GitHub API pagination returned a non-array response");
  }
  const rows: Record<string, unknown>[] = [];
  for (const page of parsed) {
    if (!Array.isArray(page)) {
      throw new Error("GitHub API pagination returned a malformed page");
    }
    for (const row of page) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        throw new Error("GitHub API pagination returned a malformed row");
      }
      rows.push(row as Record<string, unknown>);
    }
  }
  return rows;
}

function requireRepoName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!isRepoName(value)) {
    throw new PluginCliError(
      `Invalid repository "${value}"; expected owner/repo.`,
      { code: "invalid_repository" },
    );
  }
  return value;
}

const listNodeSchema = z.object({
  number: itemNumberSchema,
  title: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  author: z.object({ login: z.string(), id: z.string().optional() }).nullable(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })).max(100) }),
  assignees: z.object({
    nodes: z.array(z.object({ login: z.string() })).max(100),
  }),
  url: z.string(),
  body: z.string(),
  updatedAt: z.string(),
});
const pageInfoSchema = z.discriminatedUnion("hasNextPage", [
  z.object({ hasNextPage: z.literal(true), endCursor: z.string().min(1) }),
  z.object({
    hasNextPage: z.literal(false),
    endCursor: z.string().nullable(),
  }),
]);
const openConnectionSchema = (size: number) =>
  z.object({
    nodes: z
      .array(listNodeSchema.extend({ state: z.literal("OPEN") }))
      .max(size),
    pageInfo: pageInfoSchema,
  });
const repositoryListsSchema = z.object({
  data: z.object({
    repository: z.object({
      hasIssuesEnabled: z.boolean(),
      openIssues: openConnectionSchema(ISSUE_PAGE),
      closedIssues: z.object({
        nodes: z
          .array(listNodeSchema.extend({ state: z.literal("CLOSED") }))
          .max(CLOSED_ISSUE_PAGE),
      }),
      openPrs: openConnectionSchema(PR_PAGE),
      closedPrs: z.object({
        nodes: z
          .array(listNodeSchema.extend({ state: z.enum(["CLOSED", "MERGED"]) }))
          .max(CLOSED_PR_PAGE),
      }),
    }),
  }),
  errors: z.array(z.unknown()).max(0).optional(),
});
const listFields = `
  number title state author { login ... on User { id } }
  labels(first: 100) { nodes { name } }
  assignees(first: 100) { nodes { login } }
  url body updatedAt
`;
const repositoryListsQuery = `query RepositoryLists($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    hasIssuesEnabled
    openIssues: issues(first: ${ISSUE_PAGE}, states: [OPEN], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
      pageInfo { hasNextPage endCursor }
    }
    closedIssues: issues(first: ${CLOSED_ISSUE_PAGE}, states: [CLOSED], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
    }
    openPrs: pullRequests(first: ${PR_PAGE}, states: [OPEN], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
      pageInfo { hasNextPage endCursor }
    }
    closedPrs: pullRequests(first: ${CLOSED_PR_PAGE}, states: [CLOSED, MERGED], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
    }
  }
}`;

const openPageQuery = (
  connection: "issues" | "pullRequests",
  size: number,
) => `query OpenPage($owner: String!, $name: String!, $after: String!) {
  repository(owner: $owner, name: $name) {
    page: ${connection}(first: ${size}, after: $after, states: [OPEN], orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { ${listFields} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

async function fetchRemainingOpen(
  gh: GhRunner,
  owner: string,
  name: string,
  connection: "issues" | "pullRequests",
  size: number,
  first: z.infer<ReturnType<typeof openConnectionSchema>>,
): Promise<{
  nodes: z.infer<typeof listNodeSchema>[];
  truncated: boolean;
}> {
  const pageSchema = z.object({
    data: z.object({
      repository: z.object({ page: openConnectionSchema(size) }),
    }),
    errors: z.array(z.unknown()).max(0).optional(),
  });
  const nodes = [...first.nodes];
  let pageInfo = first.pageInfo;
  const seenCursors = new Set<string>();
  for (let pages = 1; pageInfo.hasNextPage && pages < MAX_OPEN_PAGES; pages++) {
    const after = pageInfo.endCursor;
    if (seenCursors.has(after)) {
      throw new Error(`GitHub ${connection} pagination cursor repeated`);
    }
    seenCursors.add(after);
    const raw = await gh([
      "api",
      "graphql",
      "--hostname",
      GH_HOST,
      "-f",
      `query=${openPageQuery(connection, size)}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `after=${after}`,
    ]);
    const { page } = pageSchema.parse(JSON.parse(raw)).data.repository;
    nodes.push(...page.nodes);
    pageInfo = page.pageInfo;
  }
  return { nodes, truncated: pageInfo.hasNextPage };
}

function dedupeItems(items: CachedItem[]): CachedItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.kind}:${item.number}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function fetchRepoItems(
  gh: GhRunner,
  repo: string,
): Promise<{
  items: CachedItem[];
  truncated: Array<{ kind: "issue" | "pr"; limit: number }>;
}> {
  const [owner, name] = repoNameSchema.parse(repo).split("/");
  const raw = await gh([
    "api",
    "graphql",
    "--hostname",
    GH_HOST,
    "-f",
    `query=${repositoryListsQuery}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ]);
  const {
    data: { repository },
  } = repositoryListsSchema.parse(JSON.parse(raw));
  const toItems = (
    nodes: z.infer<typeof listNodeSchema>[],
    kind: "issue" | "pr",
  ): CachedItem[] =>
    nodes.map((entry) => ({
      repo,
      number: entry.number,
      kind,
      title: entry.title,
      state: entry.state,
      author: entry.author?.id
        ? entry.author.login
        : `app/${entry.author?.login ?? ""}`,
      labels: entry.labels.nodes.map((label) => label.name),
      assignees: entry.assignees.nodes.map((user) => user.login),
      url: entry.url,
      body: entry.body,
      updatedAt: entry.updatedAt,
    }));
  const openIssues = repository.hasIssuesEnabled
    ? await fetchRemainingOpen(
        gh,
        owner,
        name,
        "issues",
        ISSUE_PAGE,
        repository.openIssues,
      )
    : { nodes: [], truncated: false };
  const openPrs = await fetchRemainingOpen(
    gh,
    owner,
    name,
    "pullRequests",
    PR_PAGE,
    repository.openPrs,
  );
  const truncated: Array<{ kind: "issue" | "pr"; limit: number }> = [];
  if (openIssues.truncated) {
    truncated.push({ kind: "issue", limit: ISSUE_PAGE * MAX_OPEN_PAGES });
  }
  if (openPrs.truncated) {
    truncated.push({ kind: "pr", limit: PR_PAGE * MAX_OPEN_PAGES });
  }
  return {
    items: dedupeItems([
      ...(repository.hasIssuesEnabled
        ? [
            ...toItems(openIssues.nodes, "issue"),
            ...toItems(repository.closedIssues.nodes, "issue"),
          ]
        : []),
      ...toItems(openPrs.nodes, "pr"),
      ...toItems(repository.closedPrs.nodes, "pr"),
    ]),
    truncated,
  };
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    extraRepos: {
      type: "string",
      label: "Extra repositories",
      description:
        'Comma-separated "owner/repo" list to track in addition to repos discovered from BB projects.',
      experimental_schema: z.string().superRefine((value, context) => {
        const { ignored } = parseExtraRepos(value);
        if (ignored.length > 0) {
          context.addIssue({
            code: "custom",
            message: `Use "owner/repo" for every entry. Invalid: ${ignored.join(", ")}`,
          });
        }
      }),
      default: "",
    },
    defaultProject: {
      type: "project",
      label: "Default BB project",
      description:
        "Where agent threads spawn for repos that are not attached to a BB project.",
    },
  });

  let ghPath: string | null = null;
  type GhState = "ready" | "needs_configuration" | "unavailable";
  let ghState: GhState = "unavailable";
  let ghAuthError: string | null = "checking gh…";

  async function resolveGh(): Promise<string> {
    if (ghPath !== null) return ghPath;
    const candidates = ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
    for (const candidate of candidates) {
      try {
        await run(candidate, ["--version"], 5_000);
        ghPath = candidate;
        return candidate;
      } catch {}
    }
    throw needsConfiguration(`GitHub CLI not found. ${GH_HINT}`);
  }

  async function gh(
    args: string[],
    timeoutMs?: number,
    priority: VcsProcessPriority = "interactive",
  ): Promise<string> {
    const file = await resolveGh();
    const { stdout } = await run(file, args, timeoutMs, priority);
    return stdout;
  }

  async function probeAuth(): Promise<void> {
    try {
      await gh(
        ["auth", "status", "--hostname", GH_HOST, "--active"],
        10_000,
        "background",
      );
      ghState = "ready";
      ghAuthError = null;
      return;
    } catch (error) {
      ghAuthError = errorMessage(error);
      if (isNeedsConfigurationError(error)) {
        ghState = "needs_configuration";
        throw error;
      }
    }
    let hasCredentials = true;
    try {
      await gh(["auth", "token", "--hostname", GH_HOST], 5_000, "background");
    } catch (error) {
      const message = errorMessage(error);
      hasCredentials = !GH_NO_CREDENTIALS.test(message);
    }
    if (!hasCredentials) {
      ghState = "needs_configuration";
      throw needsConfiguration(`GitHub CLI is not authenticated. ${GH_HINT}`);
    }
    ghState = "unavailable";
    throw ghUnavailable(
      `gh auth status failed; gh has credentials, so this is probably transient and will be retried: ${ghAuthError}`,
    );
  }

  let authProbe: Promise<void> | null = null;
  function checkAuth(): Promise<void> {
    if (authProbe === null) {
      authProbe = probeAuth().finally(() => {
        authProbe = null;
      });
    }
    return authProbe;
  }

  let repoCache: {
    repos: RepoInfo[];
    projectRepos: Map<string, string[]>;
    fetchedAt: number;
  } | null = null;

  let ignoredExtraRepos: string[] = [];
  let lastIgnoredExtraReposKey: string | null = null;

  async function discoverRepos(force = false): Promise<RepoInfo[]> {
    return (await discoverRepoCache(force)).repos;
  }

  async function discoverRepoCache(
    force = false,
  ): Promise<NonNullable<typeof repoCache>> {
    if (
      !force &&
      repoCache !== null &&
      Date.now() - repoCache.fetchedAt < 60_000
    ) {
      return repoCache;
    }
    const byRepo = new Map<string, RepoInfo>();
    const projectRepos = new Map<string, string[]>();
    try {
      const projects = await bb.sdk.projects.list();
      for (const project of projects) {
        for (const source of project.sources ?? []) {
          if (source.type !== "local_path") continue;
          try {
            const { stdout } = await run(
              "git",
              ["-C", source.path, "remote", "get-url", "origin"],
              5_000,
            );
            const repo = parseGithubRemote(stdout);
            if (repo === null) continue;
            if (!byRepo.has(repo)) {
              byRepo.set(repo, { repo, projectId: project.id });
            }
            const ownRepos = projectRepos.get(project.id) ?? [];
            if (!ownRepos.includes(repo)) {
              projectRepos.set(project.id, [...ownRepos, repo]);
            }
          } catch {}
        }
      }
    } catch (error) {
      bb.log.warn(`project discovery failed: ${errorMessage(error)}`);
    }
    const { extraRepos } = await settings.get();
    const parsed = parseExtraRepos(extraRepos);
    for (const raw of parsed.repos) {
      if (!byRepo.has(raw)) {
        byRepo.set(raw, { repo: raw, projectId: null });
      }
    }
    const ignoredKey = parsed.ignored.join(",");
    if (ignoredKey !== lastIgnoredExtraReposKey) {
      lastIgnoredExtraReposKey = ignoredKey;
      if (parsed.ignored.length > 0) {
        bb.log.warn(describeIgnoredExtraRepos(parsed.ignored));
      }
    }
    ignoredExtraRepos = parsed.ignored;
    repoCache = {
      repos: [...byRepo.values()],
      projectRepos,
      fetchedAt: Date.now(),
    };
    return repoCache;
  }

  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS items (
       repo TEXT NOT NULL,
       number INTEGER NOT NULL,
       kind TEXT NOT NULL,
       title TEXT NOT NULL,
       state TEXT NOT NULL,
       author TEXT NOT NULL,
       labels TEXT NOT NULL,
       url TEXT NOT NULL,
       body TEXT NOT NULL,
       updated_at TEXT NOT NULL,
       PRIMARY KEY (repo, kind, number)
     )`,
    `ALTER TABLE items ADD COLUMN assignees TEXT NOT NULL DEFAULT '[]'`,
    `CREATE INDEX items_kind_state_updated_number ON items (kind, state, updated_at, number)`,
  ]);

  function parseStringArray(raw: unknown): string[] {
    try {
      const parsed = JSON.parse(String(raw));
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {}
    return [];
  }

  function rowToItem(row: Record<string, unknown>): CachedItem {
    return {
      repo: String(row.repo),
      number: Number(row.number),
      kind: row.kind === "pr" ? "pr" : "issue",
      title: String(row.title),
      state: String(row.state),
      author: String(row.author),
      labels: parseStringArray(row.labels),
      assignees: parseStringArray(row.assignees),
      url: String(row.url),
      body: String(row.body),
      updatedAt: String(row.updated_at),
    };
  }

  function listCachedItems(options: {
    kind?: "issue" | "pr";
    repo?: string;
    query?: string;
    state?: "open" | "closed";
    assignee?: string;
    limit?: number;
  }): CachedItem[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.kind !== undefined) {
      clauses.push("kind = ?");
      params.push(options.kind);
    }
    if (options.repo !== undefined) {
      clauses.push("repo = ?");
      params.push(options.repo);
    }
    if (options.state === "open") {
      clauses.push("state = 'OPEN'");
    } else if (options.state === "closed") {
      clauses.push("state != 'OPEN'");
    }
    if (options.assignee !== undefined) {
      clauses.push("assignees LIKE ?");
      params.push(`%${JSON.stringify(options.assignee)}%`);
    }
    const query = options.query?.trim() ?? "";
    if (query.length > 0) {
      clauses.push(
        "(title LIKE ? OR CAST(number AS TEXT) LIKE ? OR repo LIKE ?)",
      );
      const like = `%${query.replace(/^#/, "")}%`;
      params.push(like, like, like);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = options.limit === undefined ? "" : "LIMIT ?";
    if (options.limit !== undefined) params.push(options.limit);
    const rows = db
      .prepare(
        `SELECT * FROM items ${where} ORDER BY updated_at DESC, number DESC ${limit}`,
      )
      .all(...params) as Record<string, unknown>[];
    return rows.map(rowToItem);
  }

  function getCachedItem(
    kind: "issue" | "pr",
    repo: string,
    number: number,
  ): CachedItem | null {
    const row = db
      .prepare("SELECT * FROM items WHERE repo = ? AND kind = ? AND number = ?")
      .get(repo, kind, number) as Record<string, unknown> | undefined;
    return row === undefined ? null : rowToItem(row);
  }

  function replaceRepoRows(repo: string, items: CachedItem[]): void {
    const insert = db.prepare(
      `INSERT INTO items (repo, number, kind, title, state, author, labels, assignees, url, body, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.transaction(() => {
      db.prepare("DELETE FROM items WHERE repo = ?").run(repo);
      for (const item of items) {
        insert.run(
          item.repo,
          item.number,
          item.kind,
          item.title,
          item.state,
          item.author,
          JSON.stringify(item.labels),
          JSON.stringify(item.assignees),
          item.url,
          item.body,
          item.updatedAt,
        );
      }
    })();
  }

  function patchCachedItem(
    repo: string,
    number: number,
    patch: { state?: string; assignees?: string[]; labels?: string[] },
  ): void {
    if (patch.state !== undefined) {
      db.prepare(
        "UPDATE items SET state = ? WHERE repo = ? AND kind = 'issue' AND number = ?",
      ).run(patch.state, repo, number);
    }
    if (patch.assignees !== undefined) {
      db.prepare(
        "UPDATE items SET assignees = ? WHERE repo = ? AND kind = 'issue' AND number = ?",
      ).run(JSON.stringify(patch.assignees), repo, number);
    }
    if (patch.labels !== undefined) {
      db.prepare(
        "UPDATE items SET labels = ? WHERE repo = ? AND kind = 'issue' AND number = ?",
      ).run(JSON.stringify(patch.labels), repo, number);
    }
    bb.realtime.publish("data-changed", {});
  }

  const warnedTruncated = new Set<string>();

  async function syncAll(
    force = false,
  ): Promise<{ repos: number; items: number }> {
    await checkAuth();
    const repos = await discoverRepos(force);
    const before = JSON.stringify(
      db
        .prepare(
          "SELECT repo, kind, number, updated_at FROM items ORDER BY repo, kind, number",
        )
        .all(),
    );
    let total = 0;
    let failed = 0;
    let lastFailure = "";
    for (const { repo } of repos) {
      try {
        const { items, truncated } = await fetchRepoItems(
          (args) => gh(args, undefined, "background"),
          repo,
        );
        const truncatedKeys = new Set(
          truncated.map((entry) => `${repo}:${entry.kind}`),
        );
        for (const kind of ["issue", "pr"] as const) {
          const key = `${repo}:${kind}`;
          if (!truncatedKeys.has(key)) warnedTruncated.delete(key);
        }
        for (const entry of truncated) {
          const key = `${repo}:${entry.kind}`;
          if (warnedTruncated.has(key)) continue;
          warnedTruncated.add(key);
          bb.log.warn(
            `${repo} has more than ${entry.limit} open ${entry.kind === "issue" ? "issues" : "pull requests"}; keeping the newest ${entry.limit}`,
          );
        }
        replaceRepoRows(repo, items);
        total += items.length;
      } catch (error) {
        failed += 1;
        lastFailure = errorMessage(error);
        bb.log.warn(`sync failed for ${repo}: ${lastFailure}`);
      }
    }
    if (repos.length > 0 && failed === repos.length) {
      throw ghUnavailable(
        `sync failed for all ${repos.length} repo(s); last error: ${lastFailure}`,
      );
    }
    const after = JSON.stringify(
      db
        .prepare(
          "SELECT repo, kind, number, updated_at FROM items ORDER BY repo, kind, number",
        )
        .all(),
    );
    await bb.storage.kv.set("sync-cursor", {
      lastSyncedAt: new Date().toISOString(),
    });
    if (before !== after) {
      bb.realtime.publish("data-changed", { items: total });
    }
    bb.log.info(`synced ${total} item(s) across ${repos.length} repo(s)`);
    return { repos: repos.length, items: total };
  }

  bb.background.service("sync", {
    async start(signal) {
      let failures = 0;
      while (!signal.aborted) {
        let delayMs = SYNC_INTERVAL_MS;
        try {
          await syncAll();
          failures = 0;
        } catch (error) {
          if (!isGhUnavailableError(error)) throw error;
          failures += 1;
          delayMs = Math.min(
            SYNC_RETRY_BASE_MS * 2 ** (failures - 1),
            SYNC_RETRY_MAX_MS,
          );
          bb.log.warn(
            `sync failed (retry in ${Math.round(delayMs / 1000)}s): ${errorMessage(
              error,
            )}`,
          );
        }
        if (signal.aborted) break;
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, delayMs);
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    },
  });

  try {
    await checkAuth();
  } catch (error) {
    if (isNeedsConfigurationError(error)) {
      bb.status.needsConfiguration(error.message);
    } else if (isGhUnavailableError(error)) {
      bb.log.warn(error.message);
    } else {
      throw error;
    }
  }

  function linkKey(kind: "issue" | "pr", repo: string, number: number): string {
    return `link:${kind}:${repo}#${number}`;
  }

  async function addLink(link: ThreadLink): Promise<void> {
    const key = linkKey(link.kind, link.repo, link.number);
    const existing = (await bb.storage.kv.get<ThreadLink[]>(key)) ?? [];
    await bb.storage.kv.set(key, [...existing, link]);
    bb.realtime.publish("links-changed", { key });
  }

  async function listAllLinks(): Promise<Record<string, ThreadLink[]>> {
    const keys = await bb.storage.kv.list("link:");
    const result: Record<string, ThreadLink[]> = {};
    for (const key of keys) {
      const links = await bb.storage.kv.get<ThreadLink[]>(key);
      if (links !== undefined && links.length > 0) {
        result[key.slice("link:".length)] = links;
      }
    }
    return result;
  }

  async function resolveProjectId(repo: string): Promise<string> {
    const repos = await discoverRepos();
    const info = repos.find((entry) => entry.repo === repo);
    if (info?.projectId != null) return info.projectId;
    const { defaultProject } = await settings.get();
    if (defaultProject) return defaultProject;
    throw new Error(
      `No BB project is attached to ${repo}. Create a project whose checkout has ` +
        "that origin remote, or set the defaultProject plugin setting.",
    );
  }

  async function spawnOnItem(
    kind: "issue" | "pr",
    repo: string,
    number: number,
  ): Promise<{ threadId: string }> {
    const item = getCachedItem(kind, repo, number);
    const title = item?.title ?? `${kind === "pr" ? "PR" : "issue"} #${number}`;
    const projectId = await resolveProjectId(repo);
    const ref = `${repo}#${number}`;
    const prompt =
      kind === "issue"
        ? [
            `Work on GitHub issue ${ref}: ${title}`,
            "",
            "Read the full issue and its comments first:",
            `  gh issue view ${number} -R ${repo} --comments`,
            "",
            item !== null && item.body.length > 0
              ? `Issue description:\n\n${item.body}`
              : "(no cached description — read it with the command above)",
            "",
            "Implement a fix or the requested change in this checkout. " +
              `If you open a pull request, include "Fixes #${number}" in its body.`,
          ].join("\n")
        : [
            `Review GitHub pull request ${ref}: ${title}`,
            "",
            "Read the PR and its diff:",
            `  gh pr view ${number} -R ${repo} --comments`,
            `  gh pr diff ${number} -R ${repo}`,
            "",
            "Review the change for correctness, missing tests, and design issues. " +
              "Summarize your findings with file/line references. Do not push " +
              "changes or post to GitHub unless asked.",
          ].join("\n");
    const thread = await bb.sdk.threads.spawn({
      projectId,
      environment: { type: "project-default" },
      title: sliceUtf16Head(`${ref}: ${title}`, 120),
      prompt,
    });
    await addLink({
      kind,
      repo,
      number,
      threadId: thread.id,
      createdAt: new Date().toISOString(),
    });
    bb.log.info(`spawned thread ${thread.id} for ${kind} ${ref}`);
    return { threadId: thread.id };
  }

  let viewerCache: { login: string; fetchedAt: number } | null = null;

  async function getViewer(): Promise<string> {
    if (
      viewerCache !== null &&
      Date.now() - viewerCache.fetchedAt < 60 * 60_000
    ) {
      return viewerCache.login;
    }
    const raw = await gh(["api", "user"], 15_000);
    const login = String((JSON.parse(raw) as { login?: unknown })?.login ?? "");
    if (login.length === 0)
      throw new Error("could not resolve the gh viewer login");
    viewerCache = { login, fetchedAt: Date.now() };
    return login;
  }

  const assignableCache = new Map<
    string,
    { users: string[]; fetchedAt: number }
  >();
  const labelsCache = new Map<
    string,
    { labels: string[]; fetchedAt: number }
  >();

  async function fetchPagedRestList<T>(path: string): Promise<T[]> {
    const entries: T[] = [];
    for (let page = 1; page <= MAX_METADATA_PAGES; page++) {
      const suffix = page === 1 ? "" : `&page=${page}`;
      const raw = await gh(
        ["api", `${path}?per_page=${REST_PAGE_SIZE}${suffix}`],
        15_000,
      );
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw new Error(`GitHub API ${path} returned a non-array response`);
      }
      entries.push(...(parsed as T[]));
      if (parsed.length < REST_PAGE_SIZE) break;
    }
    return entries;
  }

  async function getAssignableUsers(repo: string): Promise<string[]> {
    const cached = assignableCache.get(repo);
    if (cached !== undefined && Date.now() - cached.fetchedAt < 10 * 60_000) {
      return cached.users;
    }
    const entries = await fetchPagedRestList<{ login?: unknown }>(
      `repos/${repo}/assignees`,
    );
    const users = [
      ...new Set(
        entries
          .map((entry) => String(entry?.login ?? ""))
          .filter((login) => login.length > 0),
      ),
    ].sort((a, b) => a.localeCompare(b));
    assignableCache.set(repo, { users, fetchedAt: Date.now() });
    return users;
  }

  async function getRepoLabels(repo: string): Promise<string[]> {
    const cached = labelsCache.get(repo);
    if (cached !== undefined && Date.now() - cached.fetchedAt < 10 * 60_000) {
      return cached.labels;
    }
    const entries = await fetchPagedRestList<{ name?: unknown }>(
      `repos/${repo}/labels`,
    );
    const labels = [
      ...new Set(
        entries
          .map((entry) => String(entry?.name ?? "").trim())
          .filter((name) => name.length > 0),
      ),
    ].sort((a, b) => a.localeCompare(b));
    labelsCache.set(repo, { labels, fetchedAt: Date.now() });
    return labels;
  }

  bb.rpc.register(githubRpcContract, {
    async status() {
      if (ghState !== "ready") {
        try {
          await checkAuth();
        } catch {}
      }
      const cursor = await bb.storage.kv.get<{
        lastSyncedAt: string;
      }>("sync-cursor");
      const repos = await discoverRepos();
      return {
        ghOk: ghState === "ready",
        ghState,
        ghError: ghAuthError,
        repos,
        lastSyncedAt: cursor?.lastSyncedAt ?? null,
      };
    },

    async refresh() {
      return await syncAll(true);
    },

    async listItems(input) {
      return {
        items: listCachedItems({
          kind: input.kind,
          repo: input.repo,
          query: input.query,
          state: input.state,
          assignee: input.mine === true ? await getViewer() : undefined,
        }),
      };
    },

    async viewer() {
      return { login: await getViewer() };
    },

    async assignableUsers(input) {
      return { users: await getAssignableUsers(input.repo) };
    },

    async repositoryLabels(input) {
      return { labels: await getRepoLabels(input.repo) };
    },

    async setIssueState({ repo, number, state }): Promise<{ ok: true }> {
      await gh([
        "issue",
        state === "closed" ? "close" : "reopen",
        String(number),
        "-R",
        repo,
      ]);
      patchCachedItem(repo, number, {
        state: state === "closed" ? "CLOSED" : "OPEN",
      });
      return { ok: true };
    },

    async setAssignees({
      repo,
      number,
      assignees,
    }): Promise<{ ok: true; assignees: string[] }> {
      const next = [...new Set(assignees)];
      const current = getCachedItem("issue", repo, number)?.assignees ?? [];
      const add = next.filter((login) => !current.includes(login));
      const remove = current.filter((login) => !next.includes(login));
      if (add.length === 0 && remove.length === 0)
        return { ok: true, assignees: next };
      const args = ["issue", "edit", String(number), "-R", repo];
      if (add.length > 0) args.push("--add-assignee", add.join(","));
      if (remove.length > 0) args.push("--remove-assignee", remove.join(","));
      await gh(args);
      patchCachedItem(repo, number, { assignees: next });
      return { ok: true, assignees: next };
    },

    async setLabels({
      repo,
      number,
      labels,
    }): Promise<{ ok: true; labels: string[] }> {
      const next = [
        ...new Set(labels.map((label) => label.trim()).filter(Boolean)),
      ];
      const currentRaw = await gh(
        ["issue", "view", String(number), "-R", repo, "--json", "labels"],
        15_000,
      );
      const currentDetail = JSON.parse(currentRaw) as {
        labels?: Array<{ name?: unknown }>;
      };
      const current = (currentDetail.labels ?? [])
        .map((label) => String(label?.name ?? "").trim())
        .filter((label) => label.length > 0);
      const add = next.filter((label) => !current.includes(label));
      const remove = current.filter((label) => !next.includes(label));
      if (add.length === 0 && remove.length === 0)
        return { ok: true, labels: next };
      const args = ["issue", "edit", String(number), "-R", repo];
      for (const label of add) args.push("--add-label", label);
      for (const label of remove) args.push("--remove-label", label);
      await gh(args);
      patchCachedItem(repo, number, { labels: next });
      return { ok: true, labels: next };
    },

    async getIssue({ repo, number }) {
      const raw = await gh([
        "issue",
        "view",
        String(number),
        "-R",
        repo,
        "--json",
        "number,title,body,state,author,createdAt,updatedAt,labels,assignees,url,comments",
      ]);
      const detail = JSON.parse(raw) as {
        comments?: Array<{
          author?: { login?: unknown };
          body?: unknown;
          createdAt?: unknown;
        }>;
      } & GhListEntry;
      return {
        issue: {
          repo,
          number,
          title: String(detail.title ?? ""),
          state: String(detail.state ?? ""),
          author: String(detail.author?.login ?? ""),
          body: typeof detail.body === "string" ? detail.body : "",
          labels: (detail.labels ?? []).map((label) =>
            String(label?.name ?? ""),
          ),
          assignees: (detail.assignees ?? []).map((user) =>
            String(user?.login ?? ""),
          ),
          url: String(detail.url ?? ""),
          updatedAt: String(detail.updatedAt ?? ""),
          comments: (detail.comments ?? []).map((comment) => ({
            author: String(comment.author?.login ?? ""),
            body: typeof comment.body === "string" ? comment.body : "",
            createdAt: String(comment.createdAt ?? ""),
          })),
        },
      };
    },

    async getPull({ repo, number }) {
      const prFields =
        "number,title,body,state,isDraft,author,createdAt,updatedAt,labels," +
        "assignees,url,baseRefName,headRefName,additions,deletions," +
        "changedFiles,reviewDecision,mergeStateStatus,statusCheckRollup," +
        "comments,reviews,reviewRequests";
      const [viewRaw, reviewCommentsRaw, filesRaw] = await Promise.all([
        gh(
          ["pr", "view", String(number), "-R", repo, "--json", prFields],
          30_000,
        ),
        gh(
          [
            "api",
            "--paginate",
            "--slurp",
            `repos/${repo}/pulls/${number}/comments?per_page=100`,
          ],
          30_000,
        ),
        gh(
          [
            "api",
            "--paginate",
            "--slurp",
            `repos/${repo}/pulls/${number}/files?per_page=100`,
          ],
          30_000,
        ),
      ]);

      interface GhPullView extends GhListEntry {
        isDraft?: unknown;
        createdAt?: unknown;
        baseRefName?: unknown;
        headRefName?: unknown;
        additions?: unknown;
        deletions?: unknown;
        changedFiles?: unknown;
        reviewDecision?: unknown;
        mergeStateStatus?: unknown;
        statusCheckRollup?: Array<{
          __typename?: unknown;
          name?: unknown;
          context?: unknown;
          status?: unknown;
          conclusion?: unknown;
          state?: unknown;
          detailsUrl?: unknown;
          targetUrl?: unknown;
        }>;
        comments?: Array<{
          author?: { login?: unknown };
          body?: unknown;
          createdAt?: unknown;
        }>;
        reviews?: Array<{
          author?: { login?: unknown };
          state?: unknown;
          body?: unknown;
          submittedAt?: unknown;
        }>;
        reviewRequests?: Array<{
          login?: unknown;
          name?: unknown;
          slug?: unknown;
        }>;
      }
      const view = JSON.parse(viewRaw) as GhPullView;

      const checks = (view.statusCheckRollup ?? []).map((entry) => {
        const conclusion = String(
          entry.conclusion ?? entry.state ?? "",
        ).toUpperCase();
        const running =
          entry.conclusion === "" ||
          ["IN_PROGRESS", "QUEUED", "PENDING", "EXPECTED", "WAITING"].includes(
            String(entry.status ?? entry.state ?? "").toUpperCase(),
          );
        const status: "success" | "failure" | "pending" | "neutral" =
          conclusion === "SUCCESS"
            ? "success"
            : conclusion === "FAILURE" ||
                conclusion === "ERROR" ||
                conclusion === "TIMED_OUT"
              ? "failure"
              : running
                ? "pending"
                : "neutral";
        return {
          name: String(entry.name ?? entry.context ?? "check"),
          status,
          url: String(entry.detailsUrl ?? entry.targetUrl ?? ""),
        };
      });

      interface GhReviewComment {
        id?: unknown;
        in_reply_to_id?: unknown;
        path?: unknown;
        line?: unknown;
        original_line?: unknown;
        diff_hunk?: unknown;
        body?: unknown;
        created_at?: unknown;
        user?: { login?: unknown };
      }
      const reviewComments = parsePaginatedGhApi(
        reviewCommentsRaw,
      ) as GhReviewComment[];
      interface ReviewThread {
        path: string;
        line: number | null;
        diffHunk: string;
        comments: Array<{ author: string; body: string; createdAt: string }>;
      }
      const threadByRootId = new Map<number, ReviewThread>();
      for (const comment of reviewComments) {
        const id = Number(comment.id ?? NaN);
        const replyTo = Number(comment.in_reply_to_id ?? NaN);
        const entry = {
          author: String(comment.user?.login ?? ""),
          body: typeof comment.body === "string" ? comment.body : "",
          createdAt: String(comment.created_at ?? ""),
        };
        const rootThread = Number.isFinite(replyTo)
          ? threadByRootId.get(replyTo)
          : undefined;
        if (rootThread !== undefined) {
          rootThread.comments.push(entry);
          if (Number.isFinite(id)) threadByRootId.set(id, rootThread);
          continue;
        }
        const line = Number(comment.line ?? comment.original_line ?? NaN);
        const thread: ReviewThread = {
          path: String(comment.path ?? ""),
          line: Number.isFinite(line) ? line : null,
          diffHunk:
            typeof comment.diff_hunk === "string" ? comment.diff_hunk : "",
          comments: [entry],
        };
        if (Number.isFinite(id)) threadByRootId.set(id, thread);
      }
      const reviewThreads = [...new Set(threadByRootId.values())];

      interface GhPullFile {
        filename?: unknown;
        status?: unknown;
        additions?: unknown;
        deletions?: unknown;
        patch?: unknown;
      }
      const files = (parsePaginatedGhApi(filesRaw) as GhPullFile[]).map(
        (file) => {
          const patch = typeof file.patch === "string" ? file.patch : null;
          return {
            path: String(file.filename ?? ""),
            status: String(file.status ?? "modified"),
            additions: Number(file.additions ?? 0),
            deletions: Number(file.deletions ?? 0),
            patch: patch !== null && patch.length <= 20_000 ? patch : null,
          };
        },
      );

      return {
        pull: {
          repo,
          number,
          title: String(view.title ?? ""),
          state:
            view.isDraft === true && String(view.state ?? "") === "OPEN"
              ? "DRAFT"
              : String(view.state ?? ""),
          author: String(view.author?.login ?? ""),
          body: typeof view.body === "string" ? view.body : "",
          url: String(view.url ?? ""),
          createdAt: String(view.createdAt ?? ""),
          updatedAt: String(view.updatedAt ?? ""),
          baseRefName: String(view.baseRefName ?? ""),
          headRefName: String(view.headRefName ?? ""),
          additions: Number(view.additions ?? 0),
          deletions: Number(view.deletions ?? 0),
          changedFiles: Number(view.changedFiles ?? files.length),
          labels: (view.labels ?? []).map((label) => String(label?.name ?? "")),
          assignees: (view.assignees ?? []).map((user) =>
            String(user?.login ?? ""),
          ),
          reviewDecision: String(view.reviewDecision ?? ""),
          mergeStateStatus: String(view.mergeStateStatus ?? ""),
          reviewRequests: (view.reviewRequests ?? [])
            .map((entry) =>
              String(entry.login ?? entry.name ?? entry.slug ?? ""),
            )
            .filter((name) => name.length > 0),
          checks,
          comments: (view.comments ?? []).map((comment) => ({
            author: String(comment.author?.login ?? ""),
            body: typeof comment.body === "string" ? comment.body : "",
            createdAt: String(comment.createdAt ?? ""),
          })),
          reviews: (view.reviews ?? []).map((review) => ({
            author: String(review.author?.login ?? ""),
            state: String(review.state ?? ""),
            body: typeof review.body === "string" ? review.body : "",
            createdAt: String(review.submittedAt ?? ""),
          })),
          reviewThreads,
          files,
        },
      };
    },

    async commentPull({ repo, number, body }): Promise<{ ok: true }> {
      await gh(["pr", "comment", String(number), "-R", repo, "--body", body]);
      return { ok: true };
    },

    async threadRepos({ threadId }) {
      const thread = await bb.sdk.threads.get({ threadId });
      const { projectRepos } = await discoverRepoCache();
      return { repos: projectRepos.get(thread.projectId) ?? [] };
    },

    async pullForThread({ threadId }) {
      let environmentId: string | null = null;
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        environmentId = thread.environmentId;
        const candidates =
          environmentId === null ? thread.workEnvironmentIds : [environmentId];
        if (candidates.length > 0) {
          const rows = await bb.sdk.plugins.callRpc({
            pluginId: "bb--github-pr-status",
            method: "pullRequests",
            input: { keys: [...candidates] },
            outputSchema: environmentPullRequestUrlsSchema,
          });
          for (const candidate of candidates) {
            const result = rows[candidate];
            const url =
              result?.outcome === "available" ? result.pullRequest.url : null;
            const match =
              typeof url === "string"
                ? url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/)
                : null;
            if (match !== null) {
              return {
                pull: {
                  repo: match[1],
                  number: Number(match[2]),
                  environmentId: candidate,
                },
              };
            }
          }
        }
      } catch {}
      const links = await listAllLinks();
      for (const [key, threadLinks] of Object.entries(links)) {
        const match = key.match(/^pr:([\w.-]+\/[\w.-]+)#(\d+)$/);
        if (match === null) continue;
        if (threadLinks.some((link) => link.threadId === threadId)) {
          return {
            pull: {
              repo: match[1],
              number: Number(match[2]),
              environmentId,
            },
          };
        }
      }
      return { pull: null };
    },

    async commentIssue({ repo, number, body }): Promise<{ ok: true }> {
      await gh([
        "issue",
        "comment",
        String(number),
        "-R",
        repo,
        "--body",
        body,
      ]);
      return { ok: true };
    },

    async createIssue(input) {
      const body = input.body ?? "";
      const stdout = await gh([
        "issue",
        "create",
        "-R",
        input.repo,
        "--title",
        input.title,
        "--body",
        body,
      ]);
      const match = stdout.trim().match(/\/issues\/(\d+)\s*$/);
      const number = match !== null ? Number(match[1]) : null;
      try {
        const { items } = await fetchRepoItems(gh, input.repo);
        replaceRepoRows(input.repo, items);
        bb.realtime.publish("data-changed", {});
      } catch {}
      return { number, url: stdout.trim() };
    },

    async startWork({ repo, number }) {
      return await spawnOnItem("issue", repo, number);
    },

    async startReview({ repo, number }) {
      return await spawnOnItem("pr", repo, number);
    },

    async listLinks() {
      return { links: await listAllLinks() };
    },
  });

  function mentionItems(kind: "issue" | "pr", query: string) {
    return listCachedItems({ kind, query, state: "open", limit: 8 }).map(
      (item) => ({
        id: `${item.repo}#${item.number}`,
        title: `#${item.number} ${item.title}`,
        subtitle: item.repo,
      }),
    );
  }

  function parseMentionId(itemId: string): { repo: string; number: number } {
    const match = itemId.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
    if (match === null) throw new Error(`malformed mention id "${itemId}"`);
    return { repo: match[1], number: Number(match[2]) };
  }

  function formatMentionContext(
    kind: "issue" | "pr",
    repo: string,
    number: number,
    fields: {
      title: string;
      state: string;
      author: string;
      url: string;
      body: string;
    },
  ): { context: string } {
    const noun = kind === "pr" ? "pull request" : "issue";
    const subcommand = kind === "pr" ? "pr" : "issue";
    return {
      context: [
        `# GitHub ${noun} ${repo}#${number}: ${fields.title}`,
        "",
        `State: ${fields.state} · Author: ${fields.author}`,
        `URL: ${fields.url}`,
        "",
        fields.body.length > 0 ? fields.body : "(no description)",
        "",
        `For full comments/diff run: gh ${subcommand} view ${number} -R ${repo} --comments`,
      ].join("\n"),
    };
  }

  async function mentionContext(
    kind: "issue" | "pr",
    itemId: string,
  ): Promise<{ context: string }> {
    const { repo, number } = parseMentionId(itemId);
    const cached = getCachedItem(kind, repo, number);
    if (cached !== null) {
      return formatMentionContext(kind, repo, number, cached);
    }
    const subcommand = kind === "pr" ? "pr" : "issue";
    const raw = await gh(
      [
        subcommand,
        "view",
        String(number),
        "-R",
        repo,
        "--json",
        "number,title,body,state,author,url",
      ],
      15_000,
    );
    const detail = JSON.parse(raw) as GhListEntry;
    return formatMentionContext(kind, repo, number, {
      title: String(detail.title ?? ""),
      state: String(detail.state ?? ""),
      author: String(detail.author?.login ?? ""),
      url: String(detail.url ?? ""),
      body: typeof detail.body === "string" ? detail.body : "",
    });
  }

  bb.ui.registerMentionProvider({
    id: "issue",
    label: "GitHub issues",
    triggers: ["@", "#"],
    search({ query }) {
      return mentionItems("issue", query);
    },
    resolve(itemId) {
      return mentionContext("issue", itemId);
    },
  });

  bb.ui.registerMentionProvider({
    id: "pr",
    label: "GitHub pull requests",
    triggers: ["@", "#"],
    search({ query }) {
      return mentionItems("pr", query);
    },
    resolve(itemId) {
      return mentionContext("pr", itemId);
    },
  });

  function cachedItemSummary(item: CachedItem) {
    return {
      repo: item.repo,
      number: item.number,
      kind: item.kind,
      state: item.state,
      title: item.title,
      author: item.author,
      labels: item.labels,
      assignees: item.assignees,
      url: item.url,
      updatedAt: item.updatedAt,
    };
  }

  function listCachedItemsCommand(kind: "issue" | "pr") {
    return cliCommand({
      summary:
        kind === "pr"
          ? "List cached open pull requests"
          : "List cached open issues",
      description:
        "Reads the local cache only; run `bb github sync` to refresh it from GitHub.",
      positionals: [
        {
          name: "repo",
          description:
            "Limit the listing to one owner/repo; omit for every tracked repository",
        },
      ],
      options: {
        json: {
          type: "boolean",
          description: "Emit the cached rows as JSON instead of a text table",
        },
      },
      async run(input) {
        const repo = requireRepoName(input.positionals.repo);
        const items = listCachedItems({
          kind,
          ...(repo === undefined ? {} : { repo }),
          state: "open",
        });
        if (input.options.json) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              items: items.map(cachedItemSummary),
            }),
          };
        }
        if (items.length === 0) {
          return {
            exitCode: 0,
            stdout: "Nothing cached. Run `bb github sync` first.",
          };
        }
        return {
          exitCode: 0,
          stdout: items
            .map(
              (item) =>
                `${item.repo}#${item.number}\t[${item.state}]\t${item.title}`,
            )
            .join("\n"),
        };
      },
    });
  }

  bb.cli.register(
    defineCli({
      name: "github",
      summary: "Browse tracked GitHub repos, issues, and PRs",
      description:
        "Tracked repositories come from attached projects' GitHub remotes plus the extraRepos setting.",
      commands: {
        repos: cliCommand({
          summary: "List tracked repositories",
          options: {
            json: {
              type: "boolean",
              description:
                "Emit the repositories as JSON, including extraRepos entries that were ignored",
            },
          },
          async run(input) {
            const repos = await discoverRepos(true);
            const warning =
              ignoredExtraRepos.length > 0
                ? {
                    stderr: `${describeIgnoredExtraRepos(ignoredExtraRepos)}\n`,
                  }
                : {};
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({
                  ok: true,
                  repos,
                  ignoredExtraRepos,
                }),
                ...warning,
              };
            }
            if (repos.length === 0) {
              return {
                exitCode: 0,
                stdout:
                  "No tracked repos. Attach a project with a GitHub remote or set extraRepos.",
                ...warning,
              };
            }
            return {
              exitCode: 0,
              stdout: repos
                .map(
                  (entry) =>
                    `${entry.repo}${entry.projectId !== null ? `\t(${entry.projectId})` : ""}`,
                )
                .join("\n"),
              ...warning,
            };
          },
        }),
        issues: listCachedItemsCommand("issue"),
        prs: listCachedItemsCommand("pr"),
        sync: cliCommand({
          summary: "Refresh the cache from GitHub now",
          options: {
            json: {
              type: "boolean",
              description: "Emit the refreshed repo and item counts as JSON",
            },
          },
          async run(input) {
            const { repos, items } = await syncAll(true);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ ok: true, repos, items })
                : `Synced ${items} item(s) across ${repos} repo(s).`,
            };
          },
        }),
      },
    }),
  );
}
