// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ThreadContextSegmentReference } from "@get-bb/plugin/ui";
import { Fragment, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentPullRequest, PullRequest } from "../contract";
import { DiffPullRequest } from "./DiffPullRequest";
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

vi.mock("@get-bb/plugin/app", async (original) => ({
  ...(await original<typeof import("@get-bb/plugin/app")>()),
  useService: (service: { id: string }) =>
    service.id === "navigate"
      ? { openUrl: sdk.openUrl }
      : service.id === "threads"
        ? { observe: (id: string) => id }
        : { refresh: sdk.mutate },
  useObserve: (id?: string) =>
    id
      ? {
          status: "ready",
          data: { workEnvironmentIds: sdk.workEnvironmentIds },
        }
      : undefined,
  useObserveKeys: (_state: unknown, keys: readonly string[]) => {
    if (keys.length > 0) sdk.readKeys.push([...keys]);
    return { data: sdk.rows, error: null, loading: false };
  },
  useRefresh: () => ({ refresh: () => {}, refreshing: false }),
  useMutation: () => ({ run: sdk.mutate, pending: sdk.isPending ? [[]] : [] }),
}));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<typeof import("@get-bb/plugin-sdk/app")>()),
  experimental_Icon: () => null,
}));
vi.mock("@get-bb/plugin", async (original) => {
  const actual = await original<typeof import("@get-bb/plugin")>();
  return {
    ...actual,
    ThreadsView: {
      ...actual.ThreadsView,
      ThreadContextCardRow: ({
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
    },
    Ui: {
      ...actual.Ui,
      DetailRow: ({ children }: { children: ReactNode }) => (
        <div data-detail-row="">{children}</div>
      ),
      InfoSection: ({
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
      InfoList: <Item,>({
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
    },
    Shell: {
      ...actual.Shell,
      useSettings: () => ({ values: sdk.settings, isLoading: false }),
    },
    Workspace: {
      ...actual.Workspace,
      useEnvironment: (environmentId: string) => {
        sdk.environmentReads.push(environmentId);
        const workspaceTag = sdk.tags[environmentId];
        return workspaceTag === undefined
          ? { status: "loading" }
          : { status: "ready", data: { workspaceTag } };
      },
    },
  };
});
vi.mock("@get-bb/plugin/ui", async (original) => ({
  ...(await original<typeof import("@get-bb/plugin/ui")>()),
  copyToClipboard: async () => true,
}));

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
};

function renderPart(
  part: keyof typeof PARTS,
  segments: readonly ThreadContextSegmentReference[] = [SELF],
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
    expect(sdk.mutate).toHaveBeenCalledWith("env_c", { method: "squash" });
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
    expect(sdk.mutate).toHaveBeenCalledWith("env_a", { method: "merge" });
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
});
