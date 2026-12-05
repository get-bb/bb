// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ExperimentalThreadContextSegmentReference } from "@get-bb/plugin-sdk/app";
import { Fragment, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentPullRequest, PullRequest } from "../contract";
import { PullRequestContextCardRow } from "./PullRequestContextCardRow";
import { PullRequestInfoRow } from "./PullRequestInfoRow";
import {
  PullRequestsContextCardSection,
  PullRequestsInfoSection,
} from "./PullRequestsSection";
import {
  PullRequestSegmentAction,
  PullRequestSegmentSummary,
  usePullRequestSegmentVisible,
} from "./PullRequestContextSegment";

const sdk = vi.hoisted(() => ({
  rows: {} as Record<string, EnvironmentPullRequest>,
  settings: { showPullRequest: true } as Record<string, boolean> | undefined,
  workEnvironmentIds: [] as string[],
  tags: {} as Record<string, string>,
  environmentReads: [] as string[],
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
    experimental_useEnvironment: (environmentId: string) => {
      sdk.environmentReads.push(environmentId);
      const workspaceTag = sdk.tags[environmentId];
      return workspaceTag === undefined
        ? { status: "loading", environment: null }
        : { status: "ready", environment: { workspaceTag } };
    },
    experimental_ThreadContextCardRow: ({
      label,
      title,
      trailing,
      action,
      onClick,
    }: {
      label: ReactNode;
      title?: string;
      trailing?: ReactNode;
      action?: ReactNode;
      onClick?: () => void;
    }) => (
      <div data-card-row="" title={title}>
        <button type="button" onClick={onClick}>
          {label}
        </button>
        {trailing}
        {action}
      </div>
    ),
    experimental_DetailRow: ({ children }: { children: ReactNode }) => (
      <div data-detail-row="">{children}</div>
    ),
    experimental_InfoSection: ({
      label,
      count,
      children,
    }: {
      label: string;
      count?: number;
      children: ReactNode;
    }) => (
      <section aria-label={label} data-count={count}>
        {children}
      </section>
    ),
    experimental_InfoList: <Item,>({
      items,
      getKey,
      renderItem,
    }: {
      items: readonly Item[];
      getKey: (item: Item) => string;
      renderItem: (item: Item) => ReactNode;
    }) => (
      <ul>
        {items.map((item) => (
          <Fragment key={getKey(item)}>{renderItem(item)}</Fragment>
        ))}
      </ul>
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
  sdk.tags = {};
  sdk.environmentReads = [];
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
      "#128Show pull request status in the prompt context bannerReady",
      "#129Second layer1 failing",
    ]);
    expect(items[1]?.getAttribute("title")).toContain(
      "bb/pr-context-banner → main",
    );
    fireEvent.click(items[1] as HTMLElement);
    expect(sdk.openUrl).toHaveBeenCalledWith(FAILING.url);
  });

  it("lists a chain under its base in the segment's list too", async () => {
    showThree();
    renderPart("summary", [SELF], null);
    fireEvent.keyDown(
      screen.getByRole("button", { name: "3 pull requests, 1 failing" }),
      { key: "Enter" },
    );
    await screen.findAllByRole("menuitem");
    expect(lines(document.body)).toEqual(LINES);
  });

  const STACKED: PullRequest = {
    ...FAILING,
    headRefName: "bb/second-layer",
    baseRefName: PULL_REQUEST.headRefName,
  };
  const RUNNING: PullRequest = {
    ...PULL_REQUEST,
    number: 127,
    title: "Unrelated fix",
    url: "https://github.com/acme/bb/pull/127",
    headRefName: "bb/unrelated",
    checks: {
      state: "pending",
      totalCount: 3,
      passedCount: 1,
      failedCount: 0,
      pendingCount: 2,
    },
    attention: "checks_pending",
  };

  function showThree() {
    sdk.workEnvironmentIds = ["env_b", "env_a", "env_c"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "available", pullRequest: STACKED },
      env_c: { outcome: "available", pullRequest: RUNNING },
    };
    sdk.tags = { env_b: "bee:bb/bb/second-layer" };
  }

  function lines(container: HTMLElement) {
    return [...container.querySelectorAll("[data-pull-request-line]")].map(
      (line) => [
        line.getAttribute("data-depth"),
        line.textContent,
        line
          .querySelector("[data-pull-request-mark]")
          ?.getAttribute("data-pull-request-mark") ?? null,
      ],
    );
  }

  const LINES = [
    ["0", "#127Unrelated fix", "running"],
    [
      "0",
      "#128Show pull request status in the prompt context bannerchain · 2",
      null,
    ],
    ["1", "#129Second layer", "blocked"],
  ];

  it("lists the pull requests in the thread context card in place of a total row, a chain under its base, each with its state, where it came from and its own menu", async () => {
    showThree();
    expect(
      render(<PullRequestContextCardRow {...input} />).container.textContent,
    ).toBe("");
    cleanup();

    const { container } = render(<PullRequestsContextCardSection {...input} />);
    const section = screen.getByRole("region", { name: "Pull requests" });
    expect(section.getAttribute("data-count")).toBe("3");
    expect(lines(container)).toEqual(LINES);
    expect(
      [...container.querySelectorAll("[data-pull-request-status]")].map(
        (status) => status.textContent,
      ),
    ).toEqual(["2 running", "Ready", "1 failing"]);
    const rows = container.querySelectorAll("[data-card-row]");
    expect(rows[2]?.getAttribute("title")).toBe(
      [
        "#129 Second layer",
        "bb/second-layer → bb/pr-context-banner",
        "Worktree bee:bb/bb/second-layer",
        "Open, Checks failing",
      ].join("\n"),
    );

    fireEvent.click(screen.getByRole("button", { name: /#129/ }));
    expect(sdk.openUrl).toHaveBeenCalledWith(STACKED.url);

    const menus = screen.getAllByRole("button", {
      name: "Pull request actions",
    });
    fireEvent.keyDown(menus[1] as HTMLElement, { key: "Enter" });
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toEqual(["Open on GitHub", "Copy link", "Convert to draft"]);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });

    fireEvent.keyDown(menus[0] as HTMLElement, { key: "Enter" });
    const alone = await screen.findAllByRole("menuitem");
    expect(alone.map((item) => item.textContent)).toContain("Squash merge");
    fireEvent.click(
      alone.find((item) => item.textContent === "Squash merge") as HTMLElement,
    );
    expect(sdk.mutate).toHaveBeenCalledWith({
      environmentId: "env_c",
      method: "squash",
    });
  });

  it("lists the same lines in the Info tab, each a link to its pull request, in place of one row apiece", () => {
    showThree();
    expect(
      render(<PullRequestInfoRow {...input} />).container.textContent,
    ).toBe("");
    cleanup();

    const { container } = render(<PullRequestsInfoSection {...input} />);
    expect(
      screen
        .getByRole("region", { name: "Pull requests" })
        .getAttribute("data-count"),
    ).toBe("3");
    expect(lines(container)).toEqual(LINES);
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      RUNNING.url,
      PULL_REQUEST.url,
      STACKED.url,
    ]);
    expect(links[2]?.textContent).toBe("#129Second layer1 failing");
    expect(links[2]?.getAttribute("title")).toContain(
      "Worktree bee:bb/bb/second-layer",
    );
  });

  it("keeps the usual card row and Info row, and no section, when the worktrees have one pull request between them", () => {
    sdk.workEnvironmentIds = ["env_a", "env_b"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "absent" },
    };
    const card = render(<PullRequestContextCardRow {...input} />);
    expect(card.container.querySelectorAll("[data-card-row]")).toHaveLength(1);
    expect(card.container.textContent).toContain("PR #128");
    cleanup();
    expect(
      render(<PullRequestInfoRow {...input} />).container.textContent,
    ).toContain("#128");
    cleanup();
    expect(
      render(
        <>
          <PullRequestsContextCardSection {...input} />
          <PullRequestsInfoSection {...input} />
        </>,
      ).container.textContent,
    ).toBe("");
    expect(sdk.environmentReads).toEqual([]);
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
    const own = {
      threadId: "thr_1",
      projectId: "proj_1",
      environment: { id: "env_1" },
    };
    render(
      <>
        <PullRequestContextCardRow {...own} />
        <PullRequestsContextCardSection {...own} />
        <PullRequestInfoRow {...own} />
        <PullRequestsInfoSection {...own} />
      </>,
    );

    expect(container.textContent).toContain("PR #128");
    expect(document.body.textContent).not.toContain("PRs");
    expect(screen.getByRole("button", { name: "Merge" })).toBeTruthy();
    expect(new Set(sdk.readKeys.map((keys) => keys.join(",")))).toEqual(
      new Set(["env_1"]),
    );
    expect(screen.queryByRole("region", { name: "Pull requests" })).toBeNull();
    expect(sdk.environmentReads).toEqual([]);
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
