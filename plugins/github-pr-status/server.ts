import {
  Cli,
  Environments,
  Hosts,
  People,
  Storage,
  Threads,
  type Client,
} from "@get-bb/plugin";
import {
  cliCommand,
  defineCli,
  definePlugin,
  HttpError,
  Refusal,
  CliError,
  type ServerContext,
  type SettingDescriptors,
} from "@get-bb/plugin/server";
import { assemblePullRequest } from "./assemble.js";
import {
  HOST_VIEWS_MAX_READS,
  PullRequestHost,
  PullRequestStatus,
  SHOW_PULL_REQUEST_SETTING,
  type EnvironmentPullRequest,
  type HostPullRequestAction,
  type HostPullRequestLookup,
  type HostRefs,
  type PullRequest,
} from "./contract.js";
import { createPullRequestPersistence } from "./persistence.js";
import { createPullRequestStore } from "./store.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Print machine-readable JSON output",
} as const;

const ENVIRONMENT_POSITIONAL = [
  {
    name: "environment-id",
    description: "Environment whose current branch has the pull request",
    required: true,
  },
] as const;

const LOAD_BATCH_QUIET_MS = 50;
const LOAD_BATCH_MAX_MS = 250;

const REFRESHING_ENVIRONMENT_CHANGES: ReadonlySet<string> = new Set([
  "environment-created",
  "environment-deleted",
  "status-changed",
]);

export function environmentChangeEffect(
  changes: readonly string[],
): "refresh" | "branch" | "invalidate" | null {
  if (changes.some((change) => REFRESHING_ENVIRONMENT_CHANGES.has(change)))
    return "refresh";
  if (changes.includes("metadata-changed")) return "branch";
  if (changes.includes("git-refs-changed")) return "invalidate";
  return null;
}

type Environment = Awaited<ReturnType<Client<typeof Environments>["get"]>>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refuse(message: string): never {
  throw new Refusal({ code: "conflict", message });
}

async function runCliAction(
  action: () => Promise<{ message: string }>,
  json: boolean,
): Promise<{ exitCode: number; stdout: string }> {
  let result: { message: string };
  try {
    result = await action();
  } catch (error) {
    if (error instanceof Refusal) {
      throw new CliError(error.message, {
        code: "pull_request_action_failed",
      });
    }
    throw error;
  }
  return {
    exitCode: 0,
    stdout: json ? JSON.stringify(result) : result.message,
  };
}

function describePullRequest(pr: PullRequest): string {
  return [
    `Pull request: #${pr.number} ${pr.state} - ${pr.title}`,
    `URL: ${pr.url}`,
    `Branch: ${pr.headRefName} -> ${pr.baseRefName}`,
    `Attention: ${pr.attention}`,
    `Auto-merge: ${pr.autoMerge ? "on" : "off"}`,
    `Merge queue: ${pr.inMergeQueue === null ? "unknown" : pr.inMergeQueue ? "queued" : "not queued"}`,
    `Checks: ${pr.checks.state} (${pr.checks.passedCount} passed, ` +
      `${pr.checks.failedCount} failed, ${pr.checks.pendingCount} pending, ` +
      `${pr.checks.totalCount} total)`,
    `Review: ${pr.review.state} (${pr.review.reviewRequestCount} requested)`,
    `Merge: ${pr.mergeability.state}`,
  ].join("\n");
}

function describeEnvironmentPullRequest(
  result: EnvironmentPullRequest,
): string {
  switch (result.outcome) {
    case "available":
      return describePullRequest(result.pullRequest);
    case "absent":
      return "No pull request found";
    case "unavailable":
      return `Pull request lookup unavailable: ${result.message}`;
  }
}

const settings = {
  [SHOW_PULL_REQUEST_SETTING]: {
    type: "boolean",
    label: "Show pull request above the composer",
    description:
      "Show the pull request's status, Mark ready and merge above the composer.",
    default: true,
    live: true,
  },
} as const satisfies SettingDescriptors;
const inject = [
  Cli,
  Environments,
  Hosts,
  People,
  Storage,
  Threads,
  PullRequestHost,
] as const;
const provides = [PullRequestStatus] as const;
export default definePlugin({
  inject,
  provides,
  settings,
  apply: githubPrStatusPlugin,
});
function githubPrStatusPlugin(
  ctx: ServerContext<
    typeof inject,
    typeof provides,
    readonly [],
    typeof settings
  >,
): void {
  const host = ctx.bbGithubPrStatusHost;

  async function getEnvironment(
    environmentId: string,
  ): Promise<Environment | null> {
    try {
      return await ctx.environments.get(environmentId);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    }
  }

  const persistence = createPullRequestPersistence(ctx.storage);
  const savedLinks = persistence.links();
  const lookedUpBranches = new Map<string, string | null>(
    savedLinks.map((link) => [link.environmentId, link.branch]),
  );
  const upstreams = new Map<string, string | null>();

  async function inspectRefs(
    environmentId: string,
    refsChanged: boolean,
  ): Promise<void> {
    if (!lookedUpBranches.has(environmentId)) return;
    try {
      const environment = await getEnvironment(environmentId);
      if (environment?.status !== "ready" || environment.path === null) return;
      const refs = await host.upstream(environment.hostId, {
        path: environment.path,
      });
      const previousBranch = lookedUpBranches.get(environmentId);
      const previousOid = upstreams.get(environmentId);
      lookedUpBranches.set(environmentId, refs.branchName);
      upstreams.set(environmentId, refs.oid);
      if (previousBranch !== refs.branchName)
        store.refresh(environmentId, true);
      else if (
        refsChanged &&
        store.hasPullRequest(environmentId) &&
        refs.oid !== null &&
        previousOid !== refs.oid
      )
        store.pushed(environmentId);
    } catch (error) {
      ctx.log.debug(
        `Failed to inspect refs for ${environmentId}: ${errorMessage(error)}`,
      );
    }
  }

  type ViewRead = {
    path: string;
    known: { url: string; branchName: string | null } | null;
    refresh: boolean;
  };
  type PreparedLoad =
    | { kind: "done"; result: EnvironmentPullRequest }
    | { kind: "view"; hostId: string; read: ViewRead };

  async function prepareLoad(
    environmentId: string,
    url: string | null,
    refresh: boolean,
  ): Promise<PreparedLoad> {
    let environment: Environment | null;
    try {
      environment = await getEnvironment(environmentId);
    } catch (error) {
      return {
        kind: "done",
        result: { outcome: "unavailable", message: errorMessage(error) },
      };
    }
    if (environment === null || !environment.isGitRepo) {
      return { kind: "done", result: { outcome: "absent" } };
    }
    if (environment.status !== "ready" || environment.path === null) {
      return {
        kind: "done",
        result: { outcome: "unavailable", message: "Environment is not ready" },
      };
    }
    try {
      const machine = await ctx.hosts.get(environment.hostId);
      if (
        machine.status !== "connected" ||
        machine.lifecycle.phase !== "active"
      )
        return {
          kind: "done",
          result: {
            outcome: "unavailable",
            message: `${machine.name} isn't available. Start the machine and try again.`,
          },
        };
    } catch (error) {
      return {
        kind: "done",
        result: { outcome: "unavailable", message: errorMessage(error) },
      };
    }
    const rediscover =
      url !== null &&
      store.currentUrl(environmentId) === url &&
      store.isSettled(environmentId);
    return {
      kind: "view",
      hostId: environment.hostId,
      read: {
        path: environment.path,
        known:
          url === null || rediscover
            ? null
            : {
                url,
                branchName: lookedUpBranches.get(environmentId) ?? null,
              },
        refresh,
      },
    };
  }

  function toEnvironmentPullRequest(
    lookup: HostPullRequestLookup,
  ): EnvironmentPullRequest {
    switch (lookup.outcome) {
      case "found":
        return {
          outcome: "available",
          pullRequest: assemblePullRequest(lookup.pullRequest),
        };
      case "none":
        return { outcome: "absent" };
      case "unavailable":
        return lookup;
    }
  }

  type LoadOutcome = {
    result: EnvironmentPullRequest;
    refs: HostRefs | null;
  };
  type QueuedLoad = {
    environmentId: string;
    url: string | null;
    refresh: boolean;
    resolve(outcome: LoadOutcome): void;
  };
  let queuedLoads: QueuedLoad[] = [];
  let loadsStartedAt = 0;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;

  async function viewOnHost(
    hostId: string,
    batch: readonly { read: ViewRead; load: QueuedLoad }[],
  ): Promise<void> {
    try {
      const results = await host.views(hostId, {
        reads: batch.map((entry) => entry.read),
      });
      batch.forEach((entry, index) => {
        const view = results[index];
        if (view === undefined) {
          entry.load.resolve({
            result: {
              outcome: "unavailable",
              message: "The machine returned no pull request result",
            },
            refs: null,
          });
          return;
        }
        if (view.refs !== null) {
          lookedUpBranches.set(entry.load.environmentId, view.refs.branchName);
          upstreams.set(entry.load.environmentId, view.refs.oid);
        }
        entry.load.resolve({
          result: toEnvironmentPullRequest(view.lookup),
          refs: view.refs,
        });
      });
    } catch (error) {
      for (const entry of batch)
        entry.load.resolve({
          result: { outcome: "unavailable", message: errorMessage(error) },
          refs: null,
        });
    }
  }

  async function runLoads(loads: readonly QueuedLoad[]): Promise<void> {
    const prepared = await Promise.all(
      loads.map((load) =>
        prepareLoad(load.environmentId, load.url, load.refresh),
      ),
    );
    const views = new Map<string, { read: ViewRead; load: QueuedLoad }[]>();
    prepared.forEach((entry, index) => {
      const load = loads[index]!;
      if (entry.kind === "done") {
        load.resolve({ result: entry.result, refs: null });
        return;
      }
      const group = views.get(entry.hostId) ?? [];
      group.push({ read: entry.read, load });
      views.set(entry.hostId, group);
    });
    await Promise.all(
      [...views].flatMap(([hostId, entries]) =>
        Array.from(
          { length: Math.ceil(entries.length / HOST_VIEWS_MAX_READS) },
          (_, chunk) =>
            viewOnHost(
              hostId,
              entries.slice(
                chunk * HOST_VIEWS_MAX_READS,
                (chunk + 1) * HOST_VIEWS_MAX_READS,
              ),
            ),
        ),
      ),
    );
  }

  function runQueuedLoads(): void {
    clearTimeout(loadTimer);
    loadTimer = undefined;
    const loads = queuedLoads;
    queuedLoads = [];
    void runLoads(loads);
  }

  function loadPullRequest(
    environmentId: string,
    url: string | null,
    refresh: boolean,
  ): Promise<EnvironmentPullRequest> {
    return loadPullRequestAndBranch(environmentId, url, refresh).then(
      ({ result }) => result,
    );
  }

  function loadPullRequestAndBranch(
    environmentId: string,
    url: string | null,
    refresh: boolean,
  ): Promise<LoadOutcome> {
    return new Promise((resolve) => {
      if (queuedLoads.length === 0) loadsStartedAt = Date.now();
      queuedLoads.push({ environmentId, url, refresh, resolve });
      clearTimeout(loadTimer);
      loadTimer = setTimeout(
        () => ctx.ownWork(runQueuedLoads),
        Math.min(
          LOAD_BATCH_QUIET_MS,
          Math.max(0, loadsStartedAt + LOAD_BATCH_MAX_MS - Date.now()),
        ),
      );
    });
  }

  const store = createPullRequestStore({
    persistence,
    branch: (environmentId) => lookedUpBranches.get(environmentId) ?? null,
    load: loadPullRequest,
    publish: (environmentIds) => {
      if (environmentIds.length)
        publication.refresh("pullRequests", {
          keys: [...environmentIds],
        });
    },
    onCheckFailed: (environmentId, error) => {
      ctx.log.debug(
        `Failed to check watched pull request for ${environmentId}: ${errorMessage(error)}`,
      );
    },
  });

  ctx.effect(() => {
    checkSavedLinks();
    return () => {
      store.dispose();
      clearTimeout(loadTimer);
    };
  });
  ctx.on("environments/removed", ({ removal }) => {
    store.remove(removal.environmentId);
    lookedUpBranches.delete(removal.environmentId);
    upstreams.delete(removal.environmentId);
  });

  function checkSavedLinks(): void {
    for (const { environmentId } of savedLinks) {
      void getEnvironment(environmentId)
        .then((environment) => {
          if (environment === null) store.remove(environmentId);
        })
        .catch((error) =>
          ctx.log.debug(
            `Failed to check saved environment ${environmentId}: ${errorMessage(error)}`,
          ),
        );
    }
  }

  let watchedCount = 0;
  let stopEnvironmentEvents: (() => void) | null = null;
  function retainEnvironmentEvents(): () => void {
    watchedCount += 1;
    stopEnvironmentEvents ??= ctx.on("environments/changed", (event) => {
      const environmentId = event.id;
      if (environmentId === undefined || !store.isWatched(environmentId))
        return;
      switch (environmentChangeEffect(event.changes)) {
        case "refresh":
          store.refresh(environmentId);
          return;
        case "branch":
          void inspectRefs(
            environmentId,
            event.changes.includes("git-refs-changed"),
          );
          return;
        case "invalidate":
          void inspectRefs(environmentId, true);
          return;
        case null:
          return;
      }
    });
    return () => {
      watchedCount -= 1;
      if (watchedCount > 0) return;
      stopEnvironmentEvents?.();
      stopEnvironmentEvents = null;
    };
  }

  async function requireActionTarget(environmentId: string): Promise<{
    environment: Environment;
    path: string;
    pullRequest: PullRequest;
  }> {
    const environment = await getEnvironment(environmentId);
    if (environment === null) {
      throw new Refusal({
        code: "not_found",
        message: `Environment not found: ${environmentId}`,
      });
    }
    if (!environment.isGitRepo) {
      refuse("Pull request actions require a git environment");
    }
    if (environment.status !== "ready" || environment.path === null) {
      refuse("Environment is not ready");
    }
    const machine = await ctx.hosts.get(environment.hostId);
    if (
      machine.status !== "connected" ||
      machine.lifecycle.phase !== "active"
    ) {
      refuse(
        `${machine.name} isn't available, so its pull request can't be changed. Start the machine and try again.`,
      );
    }
    const url = store.currentUrl(environmentId);
    const checked = await loadPullRequestAndBranch(environmentId, url, true);
    let result = checked.result;
    if (
      url !== null &&
      result.outcome === "available" &&
      (result.pullRequest.state === "merged" ||
        result.pullRequest.state === "closed" ||
        result.pullRequest.headRefName !== checked.refs?.branchName)
    )
      result = await loadPullRequest(environmentId, null, true);
    if (result.outcome === "unavailable") refuse(result.message);
    if (result.outcome === "absent") refuse("No pull request found");
    return {
      environment,
      path: environment.path,
      pullRequest: result.pullRequest,
    };
  }

  async function runAction(
    environmentId: string,
    action: HostPullRequestAction,
    assertState: (pullRequest: PullRequest) => void,
  ): Promise<void> {
    const target = await requireActionTarget(environmentId);
    assertState(target.pullRequest);
    try {
      const result = await host.act(
        target.environment.hostId,
        { path: target.path, url: target.pullRequest.url, action },
        { timeoutMs: 90_000 },
      );
      if (!result.ok) refuse(result.message);
    } finally {
      store.refresh(environmentId);
    }
  }

  async function markReady(environmentId: string) {
    await runAction(environmentId, { operation: "ready" }, (pullRequest) => {
      if (pullRequest.state !== "draft") refuse("Pull request is not a draft");
    });
    return { message: "Pull request marked ready" };
  }

  async function markDraft(environmentId: string) {
    await runAction(environmentId, { operation: "draft" }, (pullRequest) => {
      if (pullRequest.state !== "open") refuse("Pull request is not open");
    });
    return { message: "Pull request converted to draft" };
  }

  async function merge(
    environmentId: string,
    method: "merge" | "squash" | "rebase",
  ) {
    await runAction(
      environmentId,
      { operation: "merge", method },
      (pullRequest) => {
        if (
          pullRequest.state !== "open" ||
          pullRequest.mergeability.state !== "mergeable"
        ) {
          refuse("Pull request is not currently mergeable");
        }
      },
    );
    return { message: "Pull request merge started" };
  }

  const publication = ctx.provide(PullRequestStatus, {
    pullRequests: {
      async read({ keys }, call) {
        const viewer = call.plugin === "bb";
        const results = await Promise.all(
          keys.map(
            async (key) => [key, await store.read(key, { viewer })] as const,
          ),
        );
        return Object.fromEntries(results);
      },
      watch(key, { signal }) {
        store.watch(key, signal);
        return retainEnvironmentEvents();
      },
    },
    async refresh(environmentId) {
      await store.reread(environmentId);
      return { ok: true } as const;
    },
    markReady,
    markDraft,
    merge: (environmentId, { method }) => merge(environmentId, method),
  });

  async function turnRanGh(threadId: string): Promise<boolean> {
    const maxPageSize = 100;
    let pageSize = maxPageSize;
    let includeCompletions = true;
    let beforeSeq: string | undefined;
    for (;;) {
      let events;
      try {
        events = await ctx.threads.events.list(threadId, {
          beforeSeq,
          order: "desc",
          limit: pageSize,
          types: includeCompletions
            ? ["item/started", "item/completed", "client/turn/requested"]
            : ["item/started", "client/turn/requested"],
        });
      } catch (error) {
        if (
          !(error instanceof HttpError) ||
          error.status !== 413 ||
          error.code !== "event_data_too_large"
        ) {
          throw error;
        }
        if (pageSize > 1) {
          pageSize = Math.floor(pageSize / 2);
        } else if (includeCompletions) {
          includeCompletions = false;
          pageSize = maxPageSize;
        } else {
          return true;
        }
        continue;
      }
      if (events.length === 0) return false;
      for (const event of events) {
        if (event.type === "client/turn/requested") return false;
        if (event.type !== "item/started" && event.type !== "item/completed")
          continue;
        const item = event.data.item;
        const command =
          item.type === "commandExecution"
            ? item.command
            : item.type === "toolCall"
              ? JSON.stringify(item.arguments ?? {})
              : "";
        if (/(?:^|[\s;|&"'])gh\s/u.test(command)) return true;
      }
      beforeSeq = String(events[events.length - 1]!.seq);
    }
  }
  async function checkThread({
    thread,
  }: {
    thread: {
      id: string;
      environmentId: string | null;
      workEnvironmentIds: readonly string[];
    };
  }): Promise<void> {
    const environmentIds = [
      ...(thread.environmentId === null ? [] : [thread.environmentId]),
      ...thread.workEnvironmentIds,
    ];
    let ranGh: boolean | undefined;
    for (const environmentId of environmentIds) {
      const watched = store.isWatched(environmentId);
      if (watched && !store.hasPullRequest(environmentId)) {
        store.refresh(environmentId, true);
        continue;
      }
      ranGh ??= await turnRanGh(thread.id);
      if (!ranGh) continue;
      if (watched) store.recheck(environmentId);
      else void store.check(environmentId);
    }
  }
  ctx.on("threads/idle", checkThread);
  ctx.on("threads/failed", checkThread);

  async function asOwner<T>(run: () => Promise<T>): Promise<T> {
    await ctx.people.requireOwner();
    return run();
  }

  ctx.cli.register(
    defineCli({
      name: "pull-request",
      access: "everyone",
      summary: "Inspect and manage an environment's GitHub pull request",
      description:
        "Runs gh on the environment's machine against its current branch. The machine must be online; bb does not wake it.",
      commands: {
        show: cliCommand({
          summary: "Show an environment's pull request",
          positionals: ENVIRONMENT_POSITIONAL,
          options: { json: JSON_OPTION },
          async run(input) {
            await ctx.people.require("viewer", {
              environment: input.positionals["environment-id"],
            });
            const result = await store.read(
              input.positionals["environment-id"],
              { viewer: false },
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : describeEnvironmentPullRequest(result),
            };
          },
        }),
        ready: cliCommand({
          summary: "Mark a pull request ready for review",
          positionals: ENVIRONMENT_POSITIONAL,
          options: { json: JSON_OPTION },
          run: (input) =>
            runCliAction(
              () =>
                asOwner(() => markReady(input.positionals["environment-id"])),
              input.options.json,
            ),
        }),
        draft: cliCommand({
          summary: "Convert a pull request to draft",
          positionals: ENVIRONMENT_POSITIONAL,
          options: { json: JSON_OPTION },
          run: (input) =>
            runCliAction(
              () =>
                asOwner(() => markDraft(input.positionals["environment-id"])),
              input.options.json,
            ),
        }),
        merge: cliCommand({
          summary: "Merge a pull request",
          positionals: ENVIRONMENT_POSITIONAL,
          options: {
            method: {
              type: "enum",
              values: ["merge", "squash", "rebase"],
              default: "merge",
              description: "Merge method",
            },
            json: JSON_OPTION,
          },
          run: (input) =>
            runCliAction(
              () =>
                asOwner(() =>
                  merge(
                    input.positionals["environment-id"],
                    input.options.method,
                  ),
                ),
              input.options.json,
            ),
        }),
      },
    }),
  );
}
