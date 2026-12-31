import { HttpError } from "@get-bb/plugin/server";
import {
  createFakePluginHost,
  startPlugin,
  type ExperimentalFakeHostRpcCall,
} from "@get-bb/plugin/bb-only/testing";
import { makeHostResponse, makeThreadResponse } from "@get-bb/plugin/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GitHubPullRequestView,
  HostPullRequestLookup,
} from "./contract.js";
import entry, { environmentChangeEffect } from "./server.js";

type Environment = Awaited<
  ReturnType<BbPluginApi["sdk"]["environments"]["get"]>
>;

function environment(overrides: Partial<Environment> = {}): Environment {
  return {
    id: "env-1",
    name: null,
    projectId: "project-1",
    hostId: "host-1",
    path: "/work/env-1",
    isGitRepo: true,
    isWorktree: true,
    branchName: "bb/pr",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: null,
    status: "ready",
    environmentProviderId: "git-worktree",
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "worktree",
    ...overrides,
  } as Environment;
}

function view(
  overrides: Partial<GitHubPullRequestView> = {},
): GitHubPullRequestView {
  return {
    number: 7,
    title: "Ship it",
    state: "OPEN",
    url: "https://github.com/acme/bb/pull/7",
    isDraft: false,
    autoMerge: false,
    inMergeQueue: false,
    baseRefName: "main",
    headRefName: "bb/pr",
    headRefOid: null,
    updatedAt: "2026-10-01T00:00:00Z",
    checks: [],
    reviewDecision: null,
    reviewRequestCount: 0,
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    ...overrides,
  };
}

type ViewRead = {
  path: string;
  known: { url: string; branchName: string | null } | null;
  refresh: boolean;
};

function viewResults(
  call: ExperimentalFakeHostRpcCall,
  lookup: (read: ViewRead) => HostPullRequestLookup = () => ({
    outcome: "found",
    pullRequest: view(),
  }),
  oid: string | null = null,
) {
  return (call.input as { reads: ViewRead[] }).reads.map((read) => ({
    lookup: lookup(read),
    refs: { oid, branchName: "bb/pr" },
  }));
}

const VIEWS = "svc.bb--github-pr-status.host.views";
const UPSTREAM = "svc.bb--github-pr-status.host.upstream";
const ACT = "svc.bb--github-pr-status.host.act";

async function plugin(bb: BbPluginApi): Promise<void> {
  await startPlugin(entry, { bb });
}
async function setup(options: {
  environments?: Record<string, Environment>;
  host?: Parameters<typeof makeHostResponse>[0];
  callHost?: (call: ExperimentalFakeHostRpcCall) => unknown;
  subscribe?: BbPluginApi["sdk"]["subscribe"];
  turnCommands?: string[];
}) {
  const environments = options.environments ?? { "env-1": environment() };
  const sdkCalls: string[] = [];
  const fake = createFakePluginHost({
    pluginId: "bb--github-pr-status",
    sdk: {
      environments: {
        get: async ({ environmentId }: { environmentId: string }) => {
          sdkCalls.push(`environments.get ${environmentId}`);
          const found = environments[environmentId];
          if (found === undefined) {
            throw new HttpError({
              status: 404,
              code: null,
              message: "Environment not found",
              body: null,
            });
          }
          return found;
        },
      },
      hosts: {
        get: async () => {
          sdkCalls.push("hosts.get");
          return makeHostResponse(options.host);
        },
      },
      ...(options.subscribe === undefined
        ? {}
        : { subscribe: options.subscribe }),
      threads: {
        events: {
          list: async () => {
            sdkCalls.push("threads.events.list");
            return [
              ...(options.turnCommands ?? []).map((command, index) => ({
                seq: 3 + index,
                type: "item/started",
                data: { item: { type: "commandExecution", command } },
              })),
              { seq: 1, type: "client/turn/requested", data: {} },
            ];
          },
        },
      },
    },
    experimental_callHostRpc:
      options.callHost ??
      ((call) => (call.method === VIEWS ? viewResults(call) : { ok: true })),
  });
  await plugin(fake.bb);
  return Object.assign(fake, { sdkCalls });
}

describe("GitHub PR Status server", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps identical snapshots unchanged across a real plugin database reload", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = await setup({});
    await fake.harness.callRpc("pullRequests", {
      keys: ["env-1"],
    });
    const next = await fake.harness.reload(plugin);
    const before = next.bb.storage
      .database()
      .prepare("SELECT total_changes() AS n")
      .get();
    vi.setSystemTime(Date.now() + 11_000);
    await next.harness.callRpc("pullRequests", {
      keys: ["env-1"],
    });
    expect(
      next.bb.storage.database().prepare("SELECT total_changes() AS n").get(),
    ).toEqual(before);
    await next.harness.dispose();
  });

  it.each([
    ["stale snapshot shape", JSON.stringify({ number: 7 })],
    ["malformed snapshot JSON", "{invalid"],
  ])("discards %s on reload and refetches", async (_, content) => {
    const fake = await setup({});
    await fake.harness.callRpc("pullRequests", {
      keys: ["env-1"],
    });
    fake.bb.storage
      .database()
      .prepare("UPDATE snapshots SET content = ?")
      .run(content);

    const next = await fake.harness.reload(plugin);
    expect(
      next.bb.storage.database().prepare("SELECT url FROM snapshots").all(),
    ).toEqual([]);
    await expect(
      next.harness.callRpc("pullRequests", { keys: ["env-1"] }),
    ).resolves.toMatchObject({
      "env-1": {
        outcome: "available",
        pullRequest: { number: 7, title: "Ship it" },
      },
    });
    expect(
      next.harness.experimental_hostRpcCalls.filter(
        (call) => call.method === VIEWS,
      ),
    ).toHaveLength(1);
    await next.harness.dispose();
  });

  it("rediscovers the branch instead of re-reading a settled link, so a newer PR replaces it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const merged = view({
      state: "MERGED",
      url: "https://github.com/acme/bb/pull/6",
      number: 6,
    });
    let branchPullRequest = merged;
    const fake = await setup({
      callHost: (call) =>
        viewResults(call, (read) => ({
          outcome: "found",
          pullRequest: read.known === null ? branchPullRequest : merged,
        })),
    });
    await fake.harness.runCli(["show", "env-1"]);
    branchPullRequest = view({ number: 8 });
    vi.setSystemTime(Date.now() + 11_000);

    await expect(
      fake.harness.runCli(["show", "env-1", "--json"]),
    ).resolves.toMatchObject({
      stdout: expect.stringContaining('"number":8'),
    });
    expect(
      fake.harness.experimental_hostRpcCalls
        .filter((call) => call.method === VIEWS)
        .map((call) => call.input),
    ).toEqual([
      { reads: [{ path: "/work/env-1", known: null, refresh: false }] },
      { reads: [{ path: "/work/env-1", known: null, refresh: false }] },
    ]);
  });

  it("re-reads a known PR in one host call and reloads on a ref event only when the upstream moved", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let changed: ((event: { id: string; changes: string[] }) => void) | null =
      null;
    let upstream = "oid-1";
    const fake = await setup({
      subscribe: (({ callback }: { callback: typeof changed }) => {
        changed = callback;
        return () => {};
      }) as never,
      callHost: (call) =>
        call.method === UPSTREAM
          ? { oid: upstream, branchName: "bb/pr" }
          : viewResults(call, undefined, "oid-1"),
    });
    const methods = () =>
      fake.harness.experimental_hostRpcCalls.map((call) => call.method);
    const stop = fake.harness.experimental_watchRpc("pullRequests", {
      key: "env-1",
    });
    await vi.waitFor(() => expect(methods()).toEqual([VIEWS]));
    vi.setSystemTime(Date.now() + 11_000);
    await fake.harness.runCli(["show", "env-1"]);

    changed!({ id: "env-1", changes: ["git-refs-changed"] });
    await vi.waitFor(() => expect(methods()).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(methods()).toHaveLength(3);
    upstream = "oid-2";
    changed!({ id: "env-1", changes: ["git-refs-changed"] });
    await vi.waitFor(() => expect(methods()).toHaveLength(5));
    stop();

    expect(methods()).toEqual([VIEWS, VIEWS, UPSTREAM, UPSTREAM, VIEWS]);
    expect(
      fake.harness.experimental_hostRpcCalls
        .filter((call) => call.method === VIEWS)
        .map((call) => call.input),
    ).toEqual([
      { reads: [{ path: "/work/env-1", known: null, refresh: false }] },
      ...Array.from({ length: 2 }, () => ({
        reads: [
          {
            path: "/work/env-1",
            known: { url: view().url, branchName: "bb/pr" },
            refresh: false,
          },
        ],
      })),
    ]);
  });

  it("serves cached rows without looking up the environment or machine again", async () => {
    const fake = await setup({});
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });
    fake.sdkCalls.length = 0;
    await expect(
      fake.harness.callRpc("pullRequests", { keys: ["env-1"] }),
    ).resolves.toMatchObject({
      "env-1": { outcome: "available", pullRequest: { number: 7 } },
    });
    expect(fake.sdkCalls).toEqual([]);
    expect(
      fake.harness.experimental_hostRpcCalls.filter(
        (call) => call.method === VIEWS,
      ),
    ).toHaveLength(1);
  });

  it("reads every requested environment in one call and one batched host read", async () => {
    const fake = await setup({
      environments: {
        "env-1": environment(),
        "env-2": environment({ id: "env-2", path: "/work/env-2" }),
        "env-plain": environment({ id: "env-plain", isGitRepo: false }),
        "env-asleep": environment({ id: "env-asleep", hostId: "host-2" }),
      },
      callHost: (call) => {
        if (call.hostId === "host-2") throw new Error("Host is suspended");
        return viewResults(call);
      },
    });

    await expect(
      fake.harness.callRpc("pullRequests", {
        keys: ["env-1", "env-2", "env-plain", "env-asleep", "env-missing"],
      }),
    ).resolves.toEqual({
      "env-1": {
        outcome: "available",
        pullRequest: expect.objectContaining({
          number: 7,
          state: "open",
          attention: "none",
        }),
      },
      "env-2": {
        outcome: "available",
        pullRequest: expect.objectContaining({ number: 7 }),
      },
      "env-plain": { outcome: "absent" },
      "env-asleep": { outcome: "unavailable", message: "Host is suspended" },
      "env-missing": { outcome: "absent" },
    });
    expect(
      fake.harness.experimental_hostRpcCalls.filter(
        (call) => call.method === VIEWS,
      ),
    ).toMatchObject([
      {
        method: VIEWS,
        input: {
          reads: [
            { path: "/work/env-1", known: null, refresh: false },
            { path: "/work/env-2", known: null, refresh: false },
          ],
        },
        hostId: "host-1",
      },
      {
        method: VIEWS,
        input: {
          reads: [{ path: "/work/env-1", known: null, refresh: false }],
        },
        hostId: "host-2",
      },
    ]);
  });

  it("sends reads that start within a few milliseconds of each other in one batched host read", async () => {
    const fake = await setup({
      environments: {
        "env-1": environment(),
        "env-2": environment({ id: "env-2", path: "/work/env-2" }),
      },
    });
    await Promise.all([
      fake.harness.callRpc("pullRequests", { keys: ["env-1"] }),
      new Promise((resolve) => setTimeout(resolve, 5)).then(() =>
        fake.harness.callRpc("pullRequests", { keys: ["env-2"] }),
      ),
    ]);
    expect(
      fake.harness.experimental_hostRpcCalls
        .filter((call) => call.method === VIEWS)
        .map((call) => call.input),
    ).toEqual([
      {
        reads: [
          { path: "/work/env-1", known: null, refresh: false },
          { path: "/work/env-2", known: null, refresh: false },
        ],
      },
    ]);
  });

  it("looks for a pull request in a watched environment a thread made when that thread goes idle, and in none it is not watching", async () => {
    const fake = await setup({
      environments: {
        "env-1": environment(),
        "env-2": environment({ id: "env-2", path: "/work/env-2" }),
      },
      subscribe: () => () => {},
      callHost: (call) =>
        call.method === VIEWS
          ? viewResults(call, () => ({ outcome: "none" }))
          : { ok: true },
    });
    const viewReads = () =>
      fake.harness.experimental_hostRpcCalls
        .filter((call) => call.method === VIEWS)
        .flatMap((call) =>
          (call.input as { reads: ViewRead[] }).reads.map((read) => read.path),
        );
    fake.harness.experimental_watchRpc("pullRequests", { key: "env-1" });
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });
    expect(viewReads()).toEqual(["/work/env-1"]);

    await fake.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        environmentId: null,
        workEnvironmentIds: ["env-2", "env-1"],
      }),
      lastAssistantText: null,
    });
    await vi.waitFor(() =>
      expect(viewReads()).toEqual(["/work/env-1", "/work/env-1"]),
    );
  });

  it("looks for a pull request in every environment a thread works in after a turn that ran gh, watched or not", async () => {
    let created = false;
    const fake = await setup({
      environments: {
        "env-1": environment(),
        "env-2": environment({ id: "env-2", path: "/work/env-2" }),
      },
      subscribe: () => () => {},
      turnCommands: ["git push -u origin HEAD && gh pr create --fill"],
      callHost: (call) =>
        call.method === VIEWS
          ? viewResults(call, () =>
              created
                ? { outcome: "found", pullRequest: view() }
                : { outcome: "none" },
            )
          : { ok: true },
    });
    const viewReads = () =>
      fake.harness.experimental_hostRpcCalls
        .filter((call) => call.method === VIEWS)
        .flatMap((call) =>
          (call.input as { reads: ViewRead[] }).reads.map((read) => read.path),
        );
    await fake.harness.callRpc("pullRequests", { keys: ["env-1", "env-2"] });
    expect(viewReads()).toEqual(["/work/env-1", "/work/env-2"]);

    created = true;
    await fake.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({
        environmentId: null,
        workEnvironmentIds: ["env-2", "env-1"],
      }),
      lastAssistantText: null,
    });
    await vi.waitFor(() => expect(viewReads()).toHaveLength(4));
    expect(viewReads().slice(2).sort()).toEqual(["/work/env-1", "/work/env-2"]);
    await expect(
      fake.harness.callRpc("pullRequests", { keys: ["env-1", "env-2"] }),
    ).resolves.toMatchObject({
      "env-1": { outcome: "available", pullRequest: { number: 7 } },
      "env-2": { outcome: "available", pullRequest: { number: 7 } },
    });
  });

  describe("oversized turn history", () => {
    const tooLarge = new HttpError({
      status: 413,
      code: "event_data_too_large",
      message: "Event page too large",
      body: null,
    });
    type Page = Parameters<BbPluginApi["sdk"]["threads"]["events"]["list"]>[0];
    const thread = makeThreadResponse({ environmentId: "env-1" });

    const MiB = 1024 * 1024;
    const fiveMiB = "x".repeat(5 * MiB);

    async function scanLongTurn(outputs: string[], ghSeq?: number) {
      const { harness } = await setup({});
      vi.useFakeTimers();
      const rows = Array.from({ length: 1000 }, (_, index) => {
        const seq = 1000 - index;
        if (seq === 1)
          return { seq, type: "client/turn/requested", data: {} } as const;
        const item = {
          type: "commandExecution",
          command: seq === ghSeq ? "gh pr view" : "pwd",
          aggregatedOutput: outputs[index] ?? "",
        };
        return {
          seq,
          type: seq === 2 ? "item/started" : "item/completed",
          data: { item },
        } as const;
      });
      const limits: number[] = [];
      harness.sdk.stub(
        "threads.events.list",
        async ({ limit, beforeSeq, types, order }: Page) => {
          expect(order).toBe("desc");
          limits.push(Number(limit));
          const page = rows
            .filter(
              (row) =>
                row.seq < Number(beforeSeq ?? 1001) &&
                types?.includes(row.type),
            )
            .slice(0, Number(limit));
          const bytes = page.reduce(
            (sum, row) => sum + (row.data.item?.aggregatedOutput.length ?? 0),
            0,
          );
          if (bytes > 8 * MiB) throw tooLarge;
          return page;
        },
      );
      const { errors } = await harness.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: null,
      });
      expect(errors).toEqual([]);
      await vi.advanceTimersByTimeAsync(250);
      const checks = harness.experimental_hostRpcCalls.map(
        (call) => call.method,
      );
      await harness.dispose();
      return { limits, checks };
    }

    it("reads a normal 1000-event turn in ten full pages", async () => {
      const { limits, checks } = await scanLongTurn([]);
      expect(limits).toEqual(Array(10).fill(100));
      expect(checks).toEqual([]);
    });

    it("returns to full pages after separating two 5 MiB completions", async () => {
      const { limits, checks } = await scanLongTurn([fiveMiB, fiveMiB]);
      expect(limits.length).toBeLessThanOrEqual(20);
      expect(limits.slice(-10)).toEqual(Array(10).fill(100));
      expect(checks).toEqual([]);
    });

    it("finds gh in an early completion after two large recent ones", async () => {
      const { limits, checks } = await scanLongTurn([fiveMiB, fiveMiB], 3);
      expect(limits.length).toBeLessThanOrEqual(20);
      expect(checks).toEqual([VIEWS]);
    });

    it.each([
      { command: "gh pr view", ghSeq: 1000 },
      { command: "pwd", ghSeq: undefined },
    ])(
      "checks once when an unreadable completion hides $command despite a readable pwd start",
      async ({ ghSeq }) => {
        const { limits, checks } = await scanLongTurn(
          ["x".repeat(9 * MiB)],
          ghSeq,
        );
        expect(checks).toEqual([VIEWS]);
        expect(limits.length).toBeLessThanOrEqual(7);
      },
    );

    it("bounds retries across pages of individually readable large events", async () => {
      const { limits, checks } = await scanLongTurn(Array(100).fill(fiveMiB));
      expect(limits.length).toBeLessThanOrEqual(24);
      expect(checks).toEqual([VIEWS]);
    });

    it.each(["gh pr view", "pwd"])(
      "stops at the current turn on a readable retry: %s",
      async (command) => {
        const { harness } = await setup({});
        vi.useFakeTimers();
        harness.sdk.stub(
          "threads.events.list",
          async ({ types, limit }: Page) => {
            if (Number(limit) > 3) throw tooLarge;
            expect(types).toContain("client/turn/requested");
            expect(types).toContain("item/completed");
            const start = (seq: number, cmd: string) => ({
              seq,
              type: "item/started",
              data: { item: { type: "toolCall", arguments: { cmd } } },
            });
            return [
              start(4, command),
              { seq: 3, type: "client/turn/requested", data: {} },
              start(2, "gh pr list"),
            ];
          },
        );
        const { errors } = await harness.emitThreadEvent("thread.failed", {
          thread,
          error: "stopped",
        });
        expect(errors).toEqual([]);
        await vi.runOnlyPendingTimersAsync();
        expect(harness.experimental_hostRpcCalls).toHaveLength(
          command === "pwd" ? 0 : 1,
        );
        await harness.dispose();
      },
    );

    it("checks once when even a single event cannot be read", async () => {
      const { harness } = await setup({});
      harness.sdk.stub("threads.events.list", async () => {
        throw tooLarge;
      });
      const { errors } = await harness.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: null,
      });
      expect(errors).toEqual([]);
      await vi.waitFor(() =>
        expect(harness.experimental_hostRpcCalls).toHaveLength(1),
      );
      await harness.dispose();
    });

    it.each([413, 500])("propagates an unrelated HTTP %i", async (status) => {
      const { harness } = await setup({});
      const failure = new HttpError({
        status,
        code: status === 413 ? "other" : "event_data_too_large",
        message: "Unexpected failure",
        body: null,
      });
      harness.sdk.stub("threads.events.list", async () => {
        throw failure;
      });
      const { errors } = await harness.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: null,
      });
      expect(errors).toEqual([failure]);
      expect(harness.sdk.callsTo("threads.events.list")).toHaveLength(1);
      await harness.dispose();
    });
  });

  it("leaves unwatched environments alone after a turn that did not run gh", async () => {
    const fake = await setup({
      subscribe: () => () => {},
      turnCommands: ["git push", "echo gh-pages"],
      callHost: (call) =>
        call.method === VIEWS
          ? viewResults(call, () => ({ outcome: "none" }))
          : { ok: true },
    });
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });
    await fake.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ environmentId: "env-1" }),
      lastAssistantText: null,
    });
    await vi.waitFor(() =>
      expect(fake.sdkCalls).toContain("threads.events.list"),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      fake.harness.experimental_hostRpcCalls.filter(
        (call) => call.method === VIEWS,
      ),
    ).toHaveLength(1);
  });

  it("refuses actions without calling a machine that isn't available", async () => {
    const fake = await setup({
      host: {
        name: "Sandbox",
        status: "disconnected",
        lifecycle: {
          phase: "suspended",
          suspendedAt: 1,
          message: null,
          pendingLog: "",
          teardown: null,
        },
      },
    });

    await expect(
      fake.harness.callRpc("merge", {
        environmentId: "env-1",
        method: "squash",
      }),
    ).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("Sandbox isn't available"),
    });
    expect(fake.harness.experimental_hostRpcCalls).toEqual([]);
  });

  it("checks the current pull request state before running an action", async () => {
    const fake = await setup({});

    await expect(
      fake.harness.callRpc("markReady", { environmentId: "env-1" }),
    ).rejects.toMatchObject({
      code: "conflict",
      message: "Pull request is not a draft",
    });
    await expect(
      fake.harness.callRpc("merge", {
        environmentId: "env-1",
        method: "rebase",
      }),
    ).resolves.toEqual({ message: "Pull request merge started" });
    expect(
      fake.harness.experimental_hostRpcCalls.filter(
        (call) => call.method === ACT,
      ),
    ).toMatchObject([
      {
        input: {
          path: "/work/env-1",
          url: "https://github.com/acme/bb/pull/7",
          action: { operation: "merge", method: "rebase" },
        },
        hostId: "host-1",
      },
    ]);
  });

  it("answers the V1 refresh and markDraft methods", async () => {
    const fake = await setup({});
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });
    await expect(
      fake.harness.callRpc("refresh", { environmentId: "env-1" }),
    ).resolves.toEqual({ ok: true });
    expect(
      fake.harness.experimental_hostRpcCalls.filter(
        (call) => call.method === VIEWS,
      ),
    ).toHaveLength(2);
    await expect(
      fake.harness.callRpc("markDraft", { environmentId: "env-1" }),
    ).resolves.toEqual({ message: "Pull request converted to draft" });
    expect(
      fake.harness.experimental_hostRpcCalls.find((call) => call.method === ACT)
        ?.input,
    ).toMatchObject({ action: { operation: "draft" } });
  });

  it("prechecks a known pull request by its URL and acts on that URL", async () => {
    const fake = await setup({});
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });

    await fake.harness.callRpc("merge", {
      environmentId: "env-1",
      method: "squash",
    });

    const calls = fake.harness.experimental_hostRpcCalls;
    expect(
      calls.filter((call) => call.method === VIEWS).map((call) => call.input),
    ).toEqual([
      { reads: [{ path: "/work/env-1", known: null, refresh: false }] },
      {
        reads: [
          {
            path: "/work/env-1",
            known: {
              url: "https://github.com/acme/bb/pull/7",
              branchName: "bb/pr",
            },
            refresh: true,
          },
        ],
      },
    ]);
    expect(calls.find((call) => call.method === ACT)?.input).toEqual({
      path: "/work/env-1",
      url: "https://github.com/acme/bb/pull/7",
      action: { operation: "merge", method: "squash" },
    });
  });

  function workspaceHost(workspace: {
    branchName: string;
    byUrl: Record<string, GitHubPullRequestView>;
    byBranch: Record<string, GitHubPullRequestView>;
  }) {
    return (call: ExperimentalFakeHostRpcCall) =>
      call.method === VIEWS
        ? (call.input as { reads: ViewRead[] }).reads.map((read) => ({
            lookup: {
              outcome: "found",
              pullRequest:
                read.known !== null &&
                read.known.branchName === workspace.branchName
                  ? workspace.byUrl[read.known.url]
                  : workspace.byBranch[workspace.branchName],
            },
            refs: { oid: null, branchName: workspace.branchName },
          }))
        : call.method === UPSTREAM
          ? { oid: null, branchName: workspace.branchName }
          : { ok: true };
  }

  it("rediscovers the branch when the known pull request has closed, and acts on the newer one", async () => {
    const closedUrl = "https://github.com/acme/bb/pull/6";
    const workspace = {
      branchName: "bb/pr",
      byUrl: {
        [closedUrl]: view({ number: 6, url: closedUrl, state: "CLOSED" }),
      },
      byBranch: { "bb/pr": view({ number: 6, url: closedUrl }) },
    };
    const fake = await setup({ callHost: workspaceHost(workspace) });
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });
    workspace.byBranch["bb/pr"] = view({
      number: 8,
      url: "https://github.com/acme/bb/pull/8",
    });

    await fake.harness.callRpc("merge", {
      environmentId: "env-1",
      method: "squash",
    });

    expect(
      fake.harness.experimental_hostRpcCalls.find((call) => call.method === ACT)
        ?.input,
    ).toMatchObject({ url: "https://github.com/acme/bb/pull/8" });
  });

  it("acts on the current branch's pull request when the known one belongs to another branch", async () => {
    const oldUrl = "https://github.com/acme/bb/pull/6";
    const oldPullRequest = view({
      number: 6,
      url: oldUrl,
      headRefName: "bb/old",
    });
    const workspace = {
      branchName: "bb/old",
      byUrl: { [oldUrl]: oldPullRequest },
      byBranch: { "bb/old": oldPullRequest, "bb/pr": view() },
    };
    const fake = await setup({ callHost: workspaceHost(workspace) });
    await fake.harness.callRpc("pullRequests", { keys: ["env-1"] });
    workspace.branchName = "bb/pr";
    await expect(
      fake.harness.callRpc("markReady", { environmentId: "env-1" }),
    ).rejects.toMatchObject({ message: "Pull request is not a draft" });

    await fake.harness.callRpc("merge", {
      environmentId: "env-1",
      method: "squash",
    });

    expect(
      fake.harness.experimental_hostRpcCalls.find((call) => call.method === ACT)
        ?.input,
    ).toMatchObject({ url: "https://github.com/acme/bb/pull/7" });
  });

  it("returns the gh failure as a refusal and the CLI prints it", async () => {
    const fake = await setup({
      callHost: (call) =>
        call.method === VIEWS
          ? viewResults(call, () => ({
              outcome: "found",
              pullRequest: view({ isDraft: true }),
            }))
          : { ok: false, message: "gh pr ready failed: HTTP 403" },
    });

    await expect(
      fake.harness.callRpc("markReady", { environmentId: "env-1" }),
    ).rejects.toMatchObject({
      code: "conflict",
      message: "gh pr ready failed: HTTP 403",
    });
    await expect(
      fake.harness.runCli(["ready", "env-1"]),
    ).resolves.toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("gh pr ready failed: HTTP 403"),
    });
  });

  it.each([
    [["status-changed"], "refresh"],
    [["environment-created"], "refresh"],
    [["environment-deleted"], "refresh"],
    [["metadata-changed"], "branch"],
    [["git-refs-changed", "metadata-changed"], "branch"],
    [["git-refs-changed"], "invalidate"],
    [["git-branches-changed"], null],
    [["work-status-changed"], null],
  ] as const)(
    "maps environment changes %j to %s, re-checking only where main did",
    (changes, effect) => {
      expect(environmentChangeEffect(changes)).toBe(effect);
    },
  );
});
