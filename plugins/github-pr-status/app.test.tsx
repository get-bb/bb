// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { EnvironmentPullRequest, PullRequest } from "./contract.js";
import { pullRequestsReadContract } from "./read-contract.js";

const app = await loadPluginApp(() => import("./app.js"));
afterEach(cleanup);

it("contributes a link to the Git Diff toolbar and a badge to Git's worktree list", () => {
  expect(app).toMatchObject({
    appSlots: [
      {
        kind: "contribution",
        target: "bb--git:diff-actions",
        id: "pull-request",
        component: expect.any(Function),
      },
      {
        kind: "contribution",
        target: "bb--git:worktree-badges",
        id: "pull-request",
        component: expect.any(Function),
      },
    ],
  });
});

function thread(
  environmentId: string | null,
  id = "thr_row",
  workEnvironmentIds: readonly string[] = [],
): PluginSidebarThread {
  return {
    id,
    projectId: "proj_row",
    title: "Row",
    titleFallback: null,
    displayTitle: "Row",
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: "/projects/proj_row/threads/thr_row",
    isHidden: false,
    environment:
      environmentId === null
        ? null
        : {
            id: environmentId,
            name: null,
            branchName: "bb/row",
            path: "/work/row",
            isWorktree: true,
            providerId: null,
            workspaceDisplayKind: "other",
          },
    host: null,
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: 1,
    latestAttentionAt: 1,
    experimental_statusChangedAt: 0,
    experimental_workEnvironmentIds: workEnvironmentIds,
  };
}

function pullRequest(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 6143,
    title: "Share and persist GitHub PR refreshes",
    state: "open",
    url: "https://github.com/get-bb/bb/pull/6143",
    baseRefName: "main",
    headRefName: "bb/row",
    updatedAt: "2026-10-22T00:00:00Z",
    autoMerge: false,
    inMergeQueue: false,
    checks: {
      state: "pending",
      totalCount: 14,
      passedCount: 11,
      failedCount: 0,
      pendingCount: 3,
    },
    review: { state: "none", reviewRequestCount: 0 },
    mergeability: {
      state: "mergeable",
      mergeStateStatus: "CLEAN",
      mergeable: "MERGEABLE",
    },
    attention: "checks_pending",
    ...overrides,
  };
}

const passingChecks: PullRequest["checks"] = {
  state: "passing",
  totalCount: 14,
  passedCount: 14,
  failedCount: 0,
  pendingCount: 0,
};

const registration = app.threadRowMetadata[0]!;
interface RowProps {
  thread: PluginSidebarThread;
  listed?: readonly PluginSidebarThread[];
}
function Row({ thread, listed = [thread] }: RowProps) {
  const data = registration.useData?.({ threads: listed });
  const Item = registration.component;
  return (
    <TooltipProvider delayDuration={0}>
      <Item thread={thread} data={data} />
    </TooltipProvider>
  );
}

function renderRow(
  props: RowProps,
  rows: Record<string, EnvironmentPullRequest>,
) {
  return renderSlot<RowProps, typeof pullRequestsReadContract>(
    { component: Row },
    props,
    {
      experimental_rpcContract: pullRequestsReadContract,
      rpc: {
        pullRequests: ({ keys }) =>
          Object.fromEntries(keys.map((key) => [key, rows[key]!])),
      },
    },
  );
}

describe("pull request badge in Git's worktree list", () => {
  const { appSlots } = app as unknown as {
    appSlots: readonly {
      target?: string;
      component: ComponentType<{ environmentId: string }>;
    }[];
  };
  const Badge = appSlots.find(
    (slot) => slot.target === "bb--git:worktree-badges",
  )!.component;
  function renderBadge(
    row: EnvironmentPullRequest,
    settings: Record<string, boolean> = { showPullRequest: true },
  ) {
    return renderSlot<
      { environmentId: string },
      typeof pullRequestsReadContract
    >(
      {
        component: (props) => (
          <TooltipProvider delayDuration={0}>
            <Badge {...props} />
          </TooltipProvider>
        ),
      },
      { environmentId: "env_pr" },
      {
        experimental_rpcContract: pullRequestsReadContract,
        rpc: { pullRequests: () => ({ env_pr: row }) },
        settings,
      },
    );
  }

  it("draws the environment's pull request as the sidebar draws it", async () => {
    const view = renderBadge({
      outcome: "available",
      pullRequest: pullRequest(),
    });
    const badge = await view.findByRole("img", {
      name: "Pull request #6143, open, checks running",
    });
    expect(badge.textContent).toBe("#6143");
    expect(view.inspection.rpcCalls).toMatchObject([
      { method: "pullRequests", input: { keys: ["env_pr"] } },
    ]);
  });

  it("draws nothing for an environment without one", async () => {
    const view = renderBadge({ outcome: "absent" });
    await waitFor(() => expect(view.inspection.rpcCalls).toHaveLength(1));
    expect(view.container.textContent).toBe("");
  });

  it("draws and reads nothing when pull requests are hidden above the composer", async () => {
    const view = renderBadge(
      { outcome: "available", pullRequest: pullRequest() },
      { showPullRequest: false },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.inspection.rpcCalls).toEqual([]);
    expect(view.container.textContent).toBe("");
  });
});

describe("pull request row metadata", () => {
  it("reads the row's PR and draws its state and checks", async () => {
    const pr = pullRequest();
    const rows: Record<string, EnvironmentPullRequest> = {
      env_row: {
        outcome: "available",
        pullRequest: pr,
      },
    };
    const view = renderRow({ thread: thread("env_row") }, rows);
    const badge = await view.findByRole("img", {
      name: "Pull request #6143, open, checks running",
    });
    expect(badge.dataset.pullRequestBadge).toBe("open");
    expect(badge.textContent).toBe("#6143");
    expect(view.inspection.rpcCalls).toMatchObject([
      {
        method: "pullRequests",
        input: { keys: ["env_row"] },
      },
    ]);
  });

  it("reads every listed row again in one request when the page shows", async () => {
    const view = renderRow(
      {
        thread: thread("env_row"),
        listed: [thread("env_row"), thread("env_other", "thr_other")],
      },
      {
        env_row: { outcome: "available", pullRequest: pullRequest() },
        env_other: { outcome: "absent" },
      },
    );
    await view.findByRole("img", { name: /Pull request #6143/ });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(view.inspection.rpcCalls).toHaveLength(2));
    expect(view.inspection.rpcCalls[1]).toMatchObject({
      method: "pullRequests",
      input: { keys: ["env_other", "env_row"] },
    });
  });

  it("reads every listed thread's environment once, in one request", async () => {
    const view = renderRow(
      {
        thread: thread("env_row"),
        listed: [
          thread("env_row"),
          thread("env_other", "thr_other"),
          thread("env_row", "thr_same_env"),
          thread(null, "thr_no_env"),
        ],
      },
      {
        env_row: { outcome: "available", pullRequest: pullRequest() },
        env_other: { outcome: "absent" },
      },
    );
    await view.findByRole("img", { name: /Pull request #6143/ });
    expect(view.inspection.rpcCalls).toMatchObject([
      { method: "pullRequests", input: { keys: ["env_other", "env_row"] } },
    ]);
  });

  it("draws the PRs of the environments a thread with none works in", async () => {
    const shared = pullRequest();
    const other = pullRequest({
      number: 7001,
      url: "https://github.com/get-bb/bb/pull/7001",
    });
    const harness = thread(null, "thr_harness", [
      "env_made",
      "env_same_pr",
      "env_other_pr",
      "env_absent",
    ]);
    const view = renderRow(
      { thread: harness, listed: [harness, thread("env_row")] },
      {
        env_row: { outcome: "absent" },
        env_made: { outcome: "available", pullRequest: shared },
        env_same_pr: { outcome: "available", pullRequest: shared },
        env_other_pr: { outcome: "available", pullRequest: other },
        env_absent: { outcome: "absent" },
      },
    );
    const badges = await view.findAllByRole("img", { name: /Pull request #/ });
    expect(badges.map((badge) => badge.textContent)).toEqual([
      "#6143",
      "#7001",
    ]);
    expect(view.inspection.rpcCalls).toMatchObject([
      {
        method: "pullRequests",
        input: {
          keys: [
            "env_absent",
            "env_made",
            "env_other_pr",
            "env_row",
            "env_same_pr",
          ],
        },
      },
    ]);
  });

  it("draws two PRs of a thread with none, then +N for the rest, marked with the worst of them and listed on hover", async () => {
    const numbers = [7001, 7002, 7003, 7004];
    const ready: Partial<PullRequest> = {
      attention: "ready_to_merge",
      checks: passingChecks,
    };
    const failing: Partial<PullRequest> = {
      attention: "checks_failed",
      checks: { ...passingChecks, state: "failing", failedCount: 1 },
    };
    const environments = numbers.map((number) => `env_${number}`);
    const harness = thread(null, "thr_harness", environments);
    const view = renderRow(
      { thread: harness },
      Object.fromEntries(
        numbers.map((number, index) => [
          `env_${number}`,
          {
            outcome: "available",
            pullRequest: pullRequest({
              number,
              title: `Change ${number}`,
              url: `https://github.com/get-bb/bb/pull/${number}`,
              ...(index === 3 ? failing : ready),
            }),
          },
        ]),
      ),
    );
    const badges = await view.findAllByRole("img", { name: /Pull request #/ });
    expect(badges.map((badge) => badge.textContent)).toEqual([
      "#7001",
      "#7002",
    ]);
    const more = view.getByRole("img", {
      name: "2 more pull requests, one needs action",
    });
    expect(more.textContent).toBe("+2");
    expect(more.querySelector('[data-icon="X"]')).not.toBeNull();
    fireEvent.pointerEnter(more);
    fireEvent.pointerMove(
      view.getByRole("img", { name: "2 more pull requests, one needs action" }),
    );
    expect(await view.findAllByText("#7003 Change 7003")).not.toHaveLength(0);
    expect(await view.findAllByText("#7004 Change 7004")).not.toHaveLength(0);
    expect(view.queryAllByText("#7001 Change 7001")).toHaveLength(0);
  });

  it("orders a thread's PRs as its card does: by number, a stacked one right after its base", async () => {
    const base = pullRequest({
      number: 9434,
      headRefName: "bb/base",
      url: "https://github.com/get-bb/bb/pull/9434",
    });
    const stacked = pullRequest({
      number: 9458,
      baseRefName: "bb/base",
      headRefName: "bb/stacked",
      url: "https://github.com/get-bb/bb/pull/9458",
    });
    const later = pullRequest({
      number: 9440,
      url: "https://github.com/get-bb/bb/pull/9440",
    });
    const earlier = pullRequest({
      number: 9274,
      url: "https://github.com/get-bb/bb/pull/9274",
    });
    const harness = thread(null, "thr_harness", [
      "env_stacked",
      "env_later",
      "env_base",
      "env_earlier",
    ]);
    const view = renderRow(
      { thread: harness },
      {
        env_stacked: { outcome: "available", pullRequest: stacked },
        env_later: { outcome: "available", pullRequest: later },
        env_base: { outcome: "available", pullRequest: base },
        env_earlier: { outcome: "available", pullRequest: earlier },
      },
    );
    const badges = await view.findAllByRole("img", { name: /Pull request #/ });
    expect(badges.map((badge) => badge.textContent)).toEqual([
      "#9274",
      "#9434",
    ]);
    fireEvent.pointerEnter(
      view.getByRole("img", { name: /2 more pull requests/ }),
    );
    fireEvent.pointerMove(
      view.getByRole("img", { name: /2 more pull requests/ }),
    );
    const listed = await view.findAllByText(/^#94(58|40) /);
    expect(listed.map((line) => line.textContent?.slice(0, 5))).toEqual(
      expect.arrayContaining(["#9458", "#9440"]),
    );
    expect(listed[0]?.textContent?.startsWith("#9458")).toBe(true);
  });

  it("ignores the environments a thread with its own environment works in", async () => {
    const view = renderRow(
      { thread: thread("env_row", "thr_row", ["env_made"]) },
      {
        env_row: { outcome: "absent" },
        env_made: { outcome: "available", pullRequest: pullRequest() },
      },
    );
    await waitFor(() => expect(view.inspection.rpcCalls).toHaveLength(1));
    expect(view.inspection.rpcCalls[0]).toMatchObject({
      input: { keys: ["env_row"] },
    });
    expect(view.queryByRole("img")).toBeNull();
  });

  it.each<[string, EnvironmentPullRequest]>([
    ["there is no PR", { outcome: "absent" }],
    [
      "the lookup is unavailable",
      { outcome: "unavailable", message: "asleep" },
    ],
  ])("draws nothing when %s", async (_case, row) => {
    const view = renderRow({ thread: thread("env_row") }, { env_row: row });
    await waitFor(() => expect(view.inspection.rpcCalls).toHaveLength(1));
    expect(view.queryByRole("img")).toBeNull();
  });

  it.each<[Partial<PullRequest>, string]>([
    [{ checks: passingChecks }, "open, checks passing"],
    [
      {
        attention: "checks_failed",
        checks: { ...passingChecks, state: "failing" },
      },
      "open, checks failing",
    ],
    [{ attention: "conflicts" }, "open, conflicts with main, checks running"],
    [
      {
        attention: "changes_requested",
        review: { state: "changes_requested", reviewRequestCount: 0 },
      },
      "open, changes requested, checks running",
    ],
    [
      {
        attention: "none",
        checks: { ...passingChecks, state: "no_checks" },
      },
      "open",
    ],
    [
      {
        state: "draft",
        attention: "draft",
        checks: { ...passingChecks, state: "failing" },
      },
      "draft, checks failing",
    ],
    [{ state: "merged", attention: "merged" }, "merged"],
  ])("labels %o as %s", async (overrides, expected) => {
    const view = renderRow(
      { thread: thread("env_row") },
      {
        env_row: {
          outcome: "available",
          pullRequest: pullRequest(overrides),
        },
      },
    );
    expect(
      await view.findByRole("img", { name: `Pull request #6143, ${expected}` }),
    ).toBeTruthy();
  });

  it("draws a cross when the PR needs action, else a dot while checks run", async () => {
    const glyph = async (overrides: Partial<PullRequest>) => {
      const view = renderRow(
        { thread: thread("env_row") },
        {
          env_row: {
            outcome: "available",
            pullRequest: pullRequest(overrides),
          },
        },
      );
      const badge = await view.findByRole("img", {
        name: /Pull request #6143/,
      });
      const drawn =
        badge.childNodes.length === 1
          ? "none"
          : badge.querySelector(".bg-attention") !== null
            ? "dot"
            : "cross";
      view.unmount();
      return drawn;
    };
    const behind: PullRequest["mergeability"] = {
      state: "blocked",
      mergeStateStatus: "BEHIND",
      mergeable: "MERGEABLE",
    };
    const changesRequested: PullRequest["review"] = {
      state: "changes_requested",
      reviewRequestCount: 0,
    };
    expect(
      await glyph({ attention: "ready_to_merge", checks: passingChecks }),
    ).toBe("none");
    expect(await glyph({ attention: "checks_pending" })).toBe("dot");
    expect(
      await glyph({
        attention: "review_requested",
        review: { state: "review_required", reviewRequestCount: 1 },
      }),
    ).toBe("dot");
    expect(
      await glyph({
        attention: "checks_failed",
        checks: { ...passingChecks, state: "failing" },
      }),
    ).toBe("cross");
    expect(await glyph({ attention: "conflicts", checks: passingChecks })).toBe(
      "cross",
    );
    expect(
      await glyph({
        attention: "changes_requested",
        review: changesRequested,
        checks: passingChecks,
      }),
    ).toBe("cross");
    expect(
      await glyph({ attention: "changes_requested", review: changesRequested }),
    ).toBe("cross");
    expect(
      await glyph({
        attention: "blocked",
        mergeability: behind,
        checks: passingChecks,
      }),
    ).toBe("cross");
    expect(
      await glyph({
        attention: "blocked",
        mergeability: { ...behind, mergeStateStatus: "BLOCKED" },
        checks: passingChecks,
      }),
    ).toBe("cross");
    expect(
      await glyph({
        state: "merged",
        attention: "merged",
        review: changesRequested,
        checks: { ...passingChecks, state: "failing" },
      }),
    ).toBe("none");
  });

  it("shows the number, title and check counts in a tooltip on hover", async () => {
    const pr = pullRequest();
    const view = renderRow(
      { thread: thread("env_row") },
      {
        env_row: {
          outcome: "available",
          pullRequest: pr,
        },
      },
    );
    const badge = await view.findByRole("img", {
      name: "Pull request #6143, open, checks running",
    });
    fireEvent.pointerEnter(badge);
    fireEvent.pointerMove(
      view.getByRole("img", {
        name: "Pull request #6143, open, checks running",
      }),
    );
    expect(
      await view.findAllByText("#6143 Share and persist GitHub PR refreshes"),
    ).not.toHaveLength(0);
    expect(
      (await view.findAllByText(/11 passed, 3 pending/)).length,
    ).toBeGreaterThan(0);
  });
});
