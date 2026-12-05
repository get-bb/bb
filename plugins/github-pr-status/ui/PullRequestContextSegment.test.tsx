// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ExperimentalThreadContextSegmentReference } from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentPullRequest, PullRequest } from "../contract";
import { PullRequestContextCardRow } from "./PullRequestContextCardRow";
import {
  PullRequestSegmentAction,
  PullRequestSegmentSummary,
  usePullRequestSegmentVisible,
} from "./PullRequestContextSegment";

const sdk = vi.hoisted(() => ({
  rows: {} as Record<string, EnvironmentPullRequest>,
  settings: { showPullRequest: true } as Record<string, boolean> | undefined,
  workEnvironmentIds: [] as string[],
  readKeys: [] as string[][],
  openUrl: vi.fn((_url: string) => true),
  mutate: vi.fn(async () => ({ message: "Merged" })),
  isPending: false,
}));

vi.mock("@get-bb/plugin-sdk/app", () => {
  return {
    experimental_useRpcKeyedQuery: (query: {
      keys: string[];
      enabled?: boolean;
    }) => {
      if (query.enabled !== false) sdk.readKeys.push(query.keys);
      return { data: sdk.rows, error: null, refetch: async () => {} };
    },
    experimental_useRpcMutation: () => ({
      mutate: sdk.mutate,
      isPending: sdk.isPending,
    }),
    experimental_useThread: (threadId: string) =>
      threadId === ""
        ? { status: "notFound", thread: null }
        : {
            status: "ready",
            thread: { workEnvironmentIds: sdk.workEnvironmentIds },
          },
    useBbNavigate: () => ({ openUrl: sdk.openUrl }),
    useSettings: () => ({ values: sdk.settings, isLoading: false }),
    experimental_copyToClipboard: async () => true,
    experimental_ThreadContextCardRow: ({
      label,
      action,
    }: {
      label: ReactNode;
      action?: ReactNode;
    }) => (
      <div data-card-row="">
        {label}
        {action}
      </div>
    ),
  };
});

vi.mock("sonner", () => ({
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

const PULL_REQUEST: PullRequest = {
  number: 128,
  title: "Show pull request status in the prompt context banner",
  state: "open",
  url: "https://github.com/acme/bb/pull/128",
  baseRefName: "main",
  headRefName: "bb/pr-context-banner",
  updatedAt: "2026-06-16T12:30:00Z",
  autoMerge: false,
  inMergeQueue: false,
  checks: {
    state: "passing",
    totalCount: 1,
    passedCount: 1,
    failedCount: 0,
    pendingCount: 0,
  },
  review: { state: "none", reviewRequestCount: 0 },
  mergeability: {
    state: "mergeable",
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
  },
  attention: "ready_to_merge",
};

const SELF = {
  key: "bb--github-pr-status/pull-request",
  pluginId: "bb--github-pr-status",
};
const CHANGED_FILES = { key: "bb--git/changed-files", pluginId: "bb--git" };
const PARENT = { key: "bb--core/parent-thread", pluginId: "bb--core" };

function show(pullRequest: PullRequest) {
  sdk.rows = { env_1: { outcome: "available", pullRequest } };
}

const PARTS = {
  summary: PullRequestSegmentSummary,
  action: PullRequestSegmentAction,
};

function renderPart(
  part: keyof typeof PARTS,
  segments: readonly ExperimentalThreadContextSegmentReference[] = [SELF],
  environment: { id: string } | null = { id: "env_1" },
) {
  const Part = PARTS[part];
  return render(
    <Part
      threadId="thr_1"
      projectId="proj_1"
      environment={environment}
      segments={segments}
      isExpanded={false}
      onToggle={() => {}}
      toggleRef={() => {}}
      collapseRef={() => {}}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sdk.rows = {};
  sdk.settings = { showPullRequest: true };
  sdk.isPending = false;
  sdk.workEnvironmentIds = [];
  sdk.readKeys = [];
  sdk.openUrl.mockClear();
  sdk.mutate.mockClear();
  window.localStorage.clear();
});

describe("pull request context segment of a thread that runs in no environment", () => {
  const FAILING: PullRequest = {
    ...PULL_REQUEST,
    number: 129,
    title: "Second layer",
    url: "https://github.com/acme/bb/pull/129",
    checks: {
      state: "failing",
      totalCount: 2,
      passedCount: 1,
      failedCount: 1,
      pendingCount: 0,
    },
    attention: "checks_failed",
  };
  const input = { threadId: "thr_1", projectId: "proj_1", environment: null };

  it("adds up the pull requests of its worktrees, says how many fail, and opens the one picked", async () => {
    sdk.workEnvironmentIds = ["env_a", "env_b", "env_c"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "available", pullRequest: FAILING },
      env_c: { outcome: "absent" },
    };

    expect(
      renderHook(() => usePullRequestSegmentVisible(input)).result.current,
    ).toBe(true);
    const { container } = renderPart("summary", [SELF], null);
    const trigger = screen.getByRole("button", {
      name: "2 pull requests, 1 failing",
    });
    expect(trigger.textContent).toBe("2 PRs · 1 failing");
    expect(container.querySelector(".fill-destructive")).not.toBeNull();
    expect(renderPart("action", [SELF], null).container.textContent).toBe("");

    fireEvent.keyDown(trigger, { key: "Enter" });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "#128Show pull request status in the prompt context banner",
      "#129Second layer",
    ]);
    fireEvent.click(items[1] as HTMLElement);
    expect(sdk.openUrl).toHaveBeenCalledWith(FAILING.url);
  });

  it("draws one total row in the thread context card for several pull requests, and the usual row for one", async () => {
    sdk.workEnvironmentIds = ["env_a", "env_b"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "available", pullRequest: FAILING },
    };
    const several = render(<PullRequestContextCardRow {...input} />);
    const rows = several.container.querySelectorAll("[data-card-row]");
    expect(rows).toHaveLength(1);
    expect(
      several.container.querySelector("[data-pull-requests-total]")
        ?.textContent,
    ).toBe("2 PRs · 1 failing");
    fireEvent.keyDown(screen.getByRole("button", { name: "Pull requests" }), {
      key: "Enter",
    });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "#128Show pull request status in the prompt context banner",
      "#129Second layer",
    ]);
    fireEvent.click(items[0] as HTMLElement);
    expect(sdk.openUrl).toHaveBeenCalledWith(PULL_REQUEST.url);
    several.unmount();

    sdk.rows = { env_a: { outcome: "available", pullRequest: PULL_REQUEST } };
    const one = render(<PullRequestContextCardRow {...input} />);
    expect(one.container.querySelectorAll("[data-card-row]")).toHaveLength(1);
    expect(
      one.container.querySelector("[data-pull-requests-total]"),
    ).toBeNull();
    expect(one.container.textContent).toContain("#128");
  });

  it("is the usual link, with its actions, when its worktrees have one pull request between them", () => {
    sdk.workEnvironmentIds = ["env_a", "env_b"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "available", pullRequest: PULL_REQUEST },
    };

    const { container } = renderPart("summary", [SELF], null);
    expect(container.textContent).toContain("PR #128");
    expect(container.textContent).not.toContain("PRs");
    renderPart("action", [SELF], null);
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    expect(sdk.mutate).toHaveBeenCalledWith({
      environmentId: "env_a",
      method: "merge",
    });
  });

  it("is hidden when no worktree has a pull request, and when the setting is off", () => {
    sdk.workEnvironmentIds = ["env_a"];
    sdk.rows = { env_a: { outcome: "absent" } };
    expect(
      renderHook(() => usePullRequestSegmentVisible(input)).result.current,
    ).toBe(false);

    sdk.rows = { env_a: { outcome: "available", pullRequest: PULL_REQUEST } };
    sdk.settings = { showPullRequest: false };
    expect(
      renderHook(() => usePullRequestSegmentVisible(input)).result.current,
    ).toBe(false);
  });
});

describe("pull request context segment", () => {
  it("keeps hook order stable as settings load and toggle", () => {
    show(PULL_REQUEST);
    sdk.settings = undefined;
    const errors = vi.spyOn(console, "error");
    const { result, rerender } = renderHook(() =>
      usePullRequestSegmentVisible({
        threadId: "thr_1",
        projectId: "proj_1",
        environment: { id: "env_1" },
      }),
    );
    expect(result.current).toBe(false);

    sdk.settings = { showPullRequest: true };
    rerender();
    expect(result.current).toBe(true);

    sdk.settings = { showPullRequest: false };
    rerender();
    expect(result.current).toBe(false);

    sdk.settings = { showPullRequest: true };
    rerender();
    expect(result.current).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });

  it("reads the pull request of the thread's environment alone, whatever worktrees the thread also made", () => {
    sdk.workEnvironmentIds = ["env_a", "env_b"];
    sdk.rows = {
      env_1: { outcome: "available", pullRequest: PULL_REQUEST },
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: {
        outcome: "available",
        pullRequest: {
          ...PULL_REQUEST,
          number: 129,
          url: "https://github.com/acme/bb/pull/129",
        },
      },
    };

    const { container } = renderPart("summary");
    renderPart("action");
    render(
      <PullRequestContextCardRow
        threadId="thr_1"
        projectId="proj_1"
        environment={{ id: "env_1" }}
      />,
    );

    expect(container.textContent).toContain("PR #128");
    expect(document.body.textContent).not.toContain("PRs");
    expect(screen.getByRole("button", { name: "Merge" })).toBeTruthy();
    expect(new Set(sdk.readKeys.map((keys) => keys.join(",")))).toEqual(
      new Set(["env_1"]),
    );
  });

  it("shows only when the thread's environment has a pull request", () => {
    show(PULL_REQUEST);
    const input = { threadId: "thr_1", projectId: "proj_1" };
    expect(
      renderHook(() =>
        usePullRequestSegmentVisible({
          ...input,
          environment: { id: "env_1" },
        }),
      ).result.current,
    ).toBe(true);
    expect(
      renderHook(() =>
        usePullRequestSegmentVisible({ ...input, environment: null }),
      ).result.current,
    ).toBe(false);
    sdk.rows = { env_1: { outcome: "absent" } };
    expect(
      renderHook(() =>
        usePullRequestSegmentVisible({
          ...input,
          environment: { id: "env_1" },
        }),
      ).result.current,
    ).toBe(false);
  });

  it.each([
    ["off", { showPullRequest: false }],
    ["loading", undefined],
  ])("hides while the Show pull request setting is %s", (_state, settings) => {
    show(PULL_REQUEST);
    sdk.settings = settings;
    expect(
      renderHook(() =>
        usePullRequestSegmentVisible({
          threadId: "thr_1",
          projectId: "proj_1",
          environment: { id: "env_1" },
        }),
      ).result.current,
    ).toBe(false);
  });

  it("labels a standalone pull request without a redundant open state", () => {
    show(PULL_REQUEST);
    const { container } = renderPart("summary");

    expect(container.textContent).toContain("PR #128");
    expect(container.textContent).not.toContain("· Open");
    expect(container.textContent).not.toContain("Ready to merge");
    expect(container.querySelector("[data-promptbox-hide-compact]")).toBeNull();
  });

  it("keeps a standalone terminal state label", () => {
    show({ ...PULL_REQUEST, state: "closed", attention: "closed" });
    expect(renderPart("summary").container.textContent).toContain(
      "PR #128 · Closed",
    );
  });

  it.each([
    ["beside changed files", [SELF, CHANGED_FILES], "PR #128", true],
    ["beside a parent thread", [PARENT, SELF], null, false],
    ["among three segments", [PARENT, SELF, CHANGED_FILES], null, false],
  ] as const)("sizes the label %s", (_, segments, label, hiddenInCompact) => {
    show({ ...PULL_REQUEST, state: "closed", attention: "closed" });
    const { container } = renderPart("summary", segments);
    const link = screen.getByRole("link", { name: /Pull request 128:/ });
    if (label) {
      expect(container.textContent).toContain(label);
      expect(container.textContent).not.toContain("Closed");
    } else {
      expect(link.textContent).not.toContain("PR #128");
    }
    expect(
      container.querySelector("[data-promptbox-hide-compact]") !== null,
    ).toBe(hiddenInCompact);
  });

  it.each([
    ["checks_pending", false, null],
    ["checks_failed", false, null],
    ["checks_failed", true, "Auto-merge"],
    ["checks_pending", true, "Auto-merge"],
    ["ready_to_merge", true, "Auto-merge"],
    ["queued", true, "Queued to merge"],
  ] as const)(
    "shows the next step and auto-merge for %s with auto-merge %s",
    (attention, autoMerge, label) => {
      show({
        ...PULL_REQUEST,
        autoMerge,
        inMergeQueue: attention === "queued",
        review: { state: "approved", reviewRequestCount: 0 },
        checks: {
          state: attention === "checks_failed" ? "failing" : "pending",
          totalCount: 1,
          passedCount: 0,
          failedCount: 0,
          pendingCount: 1,
        },
        attention,
      });
      const markup = renderPart("summary").container.innerHTML;

      if (label) {
        expect(markup).toContain(`>${label}</span>`);
      } else {
        expect(markup).not.toContain('aria-hidden="true">·</span>');
      }
      expect(markup.includes(">Auto-merge</span>")).toBe(
        label === "Auto-merge",
      );
      expect(markup).toContain(
        attention === "checks_failed"
          ? 'class="fill-destructive"'
          : 'class="fill-attention"',
      );
    },
  );

  it("keeps failed-check detail accessible without a visible label", () => {
    show({
      ...PULL_REQUEST,
      checks: {
        state: "failing",
        totalCount: 1,
        passedCount: 0,
        failedCount: 1,
        pendingCount: 0,
      },
      attention: "checks_failed",
    });
    const markup = renderPart("summary").container.innerHTML;

    expect(markup).not.toContain(">Checks failing</span>");
    expect(markup).toContain('title="Open, Checks failing"');
  });

  it.each([
    ["checked open", PULL_REQUEST, "min-w-13"],
    [
      "merged",
      {
        ...PULL_REQUEST,
        state: "merged" as const,
        attention: "merged" as const,
      },
      "min-w-8",
    ],
  ])("reserves the pill width a %s pull request needs", (_, pr, width) => {
    show(pr);
    renderPart("summary", [SELF, CHANGED_FILES]);
    const link = screen.getByRole("link", { name: /Pull request 128:/ });
    expect(
      ["min-w-8", "min-w-13"].filter((name) => link.classList.contains(name)),
    ).toEqual([width]);
  });

  it("offers Mark ready for a draft", () => {
    show({ ...PULL_REQUEST, state: "draft", attention: "draft" });
    renderPart("action");
    fireEvent.click(screen.getByRole("button", { name: "Mark ready" }));
    expect(sdk.mutate).toHaveBeenCalledWith({ environmentId: "env_1" });
  });

  it("merges with the remembered method and remembers a new one", () => {
    window.localStorage.setItem("bb.pullRequest.mergeMethod", "squash");
    show(PULL_REQUEST);
    renderPart("action", [SELF, CHANGED_FILES]);
    fireEvent.click(screen.getByRole("button", { name: "Squash merge" }));
    expect(sdk.mutate).toHaveBeenCalledWith({
      environmentId: "env_1",
      method: "squash",
    });
  });

  it("disables the actions while one runs", () => {
    sdk.isPending = true;
    show({ ...PULL_REQUEST, state: "draft", attention: "draft" });
    renderPart("action");
    expect(
      screen
        .getByRole("button", { name: "Marking..." })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each([
    [
      "an open pull request with conflicts",
      {
        ...PULL_REQUEST,
        mergeability: {
          ...PULL_REQUEST.mergeability,
          state: "conflicts" as const,
        },
      },
    ],
    [
      "a merged pull request",
      {
        ...PULL_REQUEST,
        state: "merged" as const,
        attention: "merged" as const,
      },
    ],
  ])("offers no action for %s", (_, pr) => {
    show(pr);
    expect(renderPart("action").container.textContent).toBe("");
  });
});
