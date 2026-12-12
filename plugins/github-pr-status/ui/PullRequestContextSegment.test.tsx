// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { ExperimentalThreadContextSegmentReference } from "@get-bb/plugin-sdk/app";
import { Fragment, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentPullRequest, PullRequest } from "../contract";
import { DiffPullRequest } from "./DiffPullRequest";
import { PullRequestContextCardRow } from "./PullRequestContextCardRow";
import { getPullRequestShortStatus } from "./display";
import { PullRequestInfoRow } from "./PullRequestInfoRow";
import {
  PullRequestSegmentDetails,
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

vi.mock("@get-bb/plugin-sdk/next/react", () => ({
  usePluginContext: () => ({
    threads: { byId: (id: string) => ({ observe: () => id }) },
  }),
  useObserve: (id?: string) =>
    id
      ? {
          status: "ready",
          thread: { workEnvironmentIds: sdk.workEnvironmentIds },
        }
      : undefined,
}));
vi.mock("@get-bb/plugin-sdk/app", () => {
  return {
    experimental_Icon: () => null,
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
    useBbNavigate: () => ({ openUrl: sdk.openUrl }),
    useSettings: () => ({ values: sdk.settings, isLoading: false }),
    experimental_copyToClipboard: async () => true,
    experimental_useEnvironment: (environmentId: string) => {
      if (environmentId !== "") sdk.environmentReads.push(environmentId);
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

function show(pullRequest: PullRequest) {
  sdk.rows = { env_1: { outcome: "available", pullRequest } };
}

const PARTS = {
  summary: PullRequestSegmentSummary,
  action: PullRequestSegmentAction,
  details: PullRequestSegmentDetails,
};

function renderPart(
  part: keyof typeof PARTS,
  segments: readonly ExperimentalThreadContextSegmentReference[] = [SELF],
  environment: { id: string } | null = { id: "env_1" },
  { isExpanded = false, onToggle = () => {} } = {},
) {
  const Part = PARTS[part];
  return render(
    <Part
      threadId="thr_1"
      projectId="proj_1"
      environment={environment}
      segments={segments}
      isExpanded={isExpanded}
      onToggle={onToggle}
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

  it("adds up the pull requests of its worktrees, says how many fail, and expands them inline as the card's rows", async () => {
    sdk.workEnvironmentIds = ["env_a", "env_b", "env_c"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "available", pullRequest: FAILING },
      env_c: { outcome: "absent" },
    };

    expect(
      renderHook(() => usePullRequestSegmentVisible(input)).result.current,
    ).toBe(true);
    const onToggle = vi.fn();
    const { container } = renderPart("summary", [SELF], null, { onToggle });
    const trigger = screen.getByRole("button", {
      name: "2 pull requests, 1 failing",
    });
    expect(trigger.textContent).toBe("2 PRs · 1 failing");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".fill-destructive")).not.toBeNull();
    expect(renderPart("action", [SELF], null).container.textContent).toBe("");
    fireEvent.click(trigger);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();

    const details = renderPart("details", [SELF], null, { isExpanded: true });
    const rows = [
      ...details.container.querySelectorAll("[data-card-row]"),
    ] as HTMLElement[];
    expect(rows.map((row) => row.textContent)).toEqual([
      "#128Show pull request status in the prompt context bannerReady",
      "#129Second layer1 failing",
    ]);
    expect(rows[1]?.getAttribute("title")).toContain(
      "bb/pr-context-banner → main",
    );
    expect(
      within(details.container).getAllByRole("button", {
        name: "Pull request actions",
      }),
    ).toHaveLength(2);
    fireEvent.click(within(rows[1]!).getByRole("button", { name: /#129/ }));
    expect(sdk.openUrl).toHaveBeenCalledWith(FAILING.url);
  });

  it("gives each Info tab row the card's menu, and a lone pull request's Info row the same line", async () => {
    sdk.workEnvironmentIds = ["env_a", "env_b"];
    sdk.rows = {
      env_a: { outcome: "available", pullRequest: PULL_REQUEST },
      env_b: { outcome: "available", pullRequest: FAILING },
    };
    const section = render(
      <PullRequestsInfoSection
        threadId="thr_1"
        projectId="proj_1"
        environment={null}
      />,
    );
    expect(
      [...section.container.querySelectorAll("a[href]")].map((link) =>
        link.getAttribute("href"),
      ),
    ).toEqual([PULL_REQUEST.url, FAILING.url]);
    const menus = within(section.container).getAllByRole("button", {
      name: "Pull request actions",
    });
    expect(menus).toHaveLength(2);
    fireEvent.keyDown(menus[1] as HTMLElement, { key: "Enter" });
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
    ).toContain("Copy link");
    cleanup();

    sdk.rows = { env_1: { outcome: "available", pullRequest: PULL_REQUEST } };
    const row = render(
      <PullRequestInfoRow
        threadId="thr_1"
        projectId="proj_1"
        environment={{ id: "env_1" }}
      />,
    );
    expect(row.container.textContent).toBe(
      "#128Show pull request status in the prompt context bannerReady",
    );
    expect(
      within(row.container).getByRole("button", {
        name: "Pull request actions",
      }),
    ).toBeTruthy();
  });

  it("draws no inline list for a lone pull request", () => {
    sdk.workEnvironmentIds = ["env_a"];
    sdk.rows = { env_a: { outcome: "available", pullRequest: PULL_REQUEST } };
    expect(
      renderPart("details", [SELF], null, { isExpanded: true }).container
        .textContent,
    ).toBe("");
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
          .querySelector("[data-github-status]")
          ?.getAttribute("data-github-status") ?? null,
      ],
    );
  }

  const LINES = [
    ["0", "#127Unrelated fix", "pending"],
    [
      "0",
      "#128Show pull request status in the prompt context banner",
      "success",
    ],
    ["1", "#129Second layer", "failure"],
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

  it("draws a lone pull request's card row as a line of the Pull requests list: GitHub icon with its checks, number, title and status", () => {
    showThree();
    sdk.rows = {
      ...sdk.rows,
      env_1: { outcome: "available", pullRequest: PULL_REQUEST },
    };
    const single = render(
      <PullRequestContextCardRow
        threadId="thr_1"
        projectId="proj_1"
        environment={{ id: "env_1" }}
      />,
    ).container;
    const list = render(
      <PullRequestsContextCardSection {...input} />,
    ).container;
    const line = (container: HTMLElement) =>
      container
        .querySelector('[data-pull-request-line="128"]')
        ?.closest("[data-card-row]");
    expect(line(single)?.textContent).toBe(line(list)?.textContent);
    expect(line(single)?.textContent).toBe(
      "#128Show pull request status in the prompt context bannerReady",
    );
    expect(
      line(single)
        ?.querySelector("[data-github-status]")
        ?.getAttribute("data-github-status"),
    ).toBe("success");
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
});

it("shows the selected worktree's PR in Git without forcing a refresh or retaining a stale link", () => {
  show(PULL_REQUEST);
  const view = render(<DiffPullRequest environmentId="env_1" />);
  const link = screen.getByRole("link", { name: /Pull request #128/ });
  expect(link.getAttribute("href")).toBe(PULL_REQUEST.url);
  fireEvent.click(link);
  expect(sdk.openUrl).toHaveBeenCalledWith(PULL_REQUEST.url);
  view.rerender(<DiffPullRequest environmentId="env_2" />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(sdk.readKeys).toEqual([["env_1"], ["env_2"]]);
  expect(sdk.mutate).not.toHaveBeenCalled();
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

  it("says Draft for a draft whose checks need nothing from you, and what is failing when they do", () => {
    const draft = {
      ...PULL_REQUEST,
      state: "draft" as const,
      attention: "draft" as const,
    };
    expect(
      getPullRequestShortStatus({
        ...draft,
        checks: { ...draft.checks, state: "passing" },
      })?.label,
    ).toBe("Draft");
    expect(
      getPullRequestShortStatus({
        ...draft,
        checks: { ...draft.checks, state: "pending", pendingCount: 2 },
      })?.label,
    ).toBe("Draft");
    expect(
      getPullRequestShortStatus({
        ...draft,
        checks: { ...draft.checks, state: "failing", failedCount: 1 },
      }),
    ).toEqual({ label: "1 failing", tone: "action" });
  });
});
