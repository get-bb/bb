// @vitest-environment jsdom

import { createDeferredPromise } from "@bb/test-helpers";
import { threadContext } from "../test-thread-context.js";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import type {
  ExperimentalEnvironmentState,
  ExperimentalLiveFileTarget,
  ExperimentalThreadState,
  ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import {
  makeEnvironment,
  makeThreadWithRuntime,
} from "@bb/test-helpers/domain-fixtures";
import type { JsonValue } from "@get-bb/plugin-sdk";
import {
  makeWorkspaceStatus,
  makeWorkspaceWorkingTree,
} from "../../testing.js";
import { gitRpcContract } from "../../rpc-contract.js";
import type { GitStatusRow } from "../../contract.js";
import { makeDiffFileEntry } from "./diff-file-fixtures.js";
import { createDiffTab, DiffTab } from "./DiffTab.js";
import { useDiffTabVisible } from "./diff-tab-visible.js";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    range: { startIndex: 0, endIndex: count - 1 },
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 40,
      })),
    getTotalSize: () => count * 40,
    measureElement: () => {},
    getOffsetForIndex: (index: number) => [index * 40, "start"],
  }),
}));

afterEach(cleanup);

const PROPS: ExperimentalThreadTabProps = {
  threadId: "thr-1",
  environment: { id: "env-1" },
};

const RPC: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
  status: ({ keys }) =>
    Object.fromEntries(
      keys.map((key) => [
        key,
        { outcome: "available" as const, workspace: makeWorkspaceStatus() },
      ]),
    ),
  files: () => ({
    outcome: "available",
    files: [],
    truncated: false,
    shortstat: "",
    mergeBaseRef: null,
    initialPatches: [],
    repos: [],
  }),
  viewed: () => ({ files: [] }),
  branches: () => ({
    branches: [],
    branchesTruncated: false,
    remoteBranches: [],
    remoteBranchesTruncated: false,
    selectedBranch: null,
  }),
};

function statusRows(row: GitStatusRow) {
  return ({ keys }: { keys: string[] }) =>
    Object.fromEntries(keys.map((key) => [key, row]));
}

const DETAILS = { path: "/work/env-1", hostId: "host-1" };

function renderTab(
  rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {},
  options: {
    environmentId?: string;
    details?: typeof DETAILS;
    canOpenFileExternally?: (target: ExperimentalLiveFileTarget) => boolean;
    experimental_copyToClipboard?: (args: { text: string }) => Promise<boolean>;
    experimental_fixedTabTarget?: { tabId: string; target: JsonValue };
    tabVisible?: boolean;
  } = {},
) {
  const {
    environmentId = "env-1",
    details = DETAILS,
    ...slotOptions
  } = options;
  return renderSlot(
    { component: DiffTab },
    { ...PROPS, environment: { id: environmentId } },
    {
      rpc: { ...RPC, ...rpc } as PluginRpcTestHandlers<typeof gitRpcContract>,
      experimental_rpcContract: gitRpcContract,
      pluginId: "bb--git",
      appContext: threadContext({}, details),
      ...slotOptions,
    },
  );
}

function VisibilityProbe(props: ExperimentalThreadTabProps) {
  return <output>{String(useDiffTabVisible(props))}</output>;
}

describe("useDiffTabVisible", () => {
  it.each([
    [
      "hidden without an environment",
      null,
      { outcome: "available" as const, workspace: makeWorkspaceStatus() },
      "false",
    ],
    [
      "shown for a git workspace",
      { id: "env-1" },
      { outcome: "available" as const, workspace: makeWorkspaceStatus() },
      "true",
    ],
    [
      "hidden for a workspace that is not a git repository",
      { id: "env-1" },
      {
        outcome: "not_applicable" as const,
        reason: "non_git_environment" as const,
        message: "Not a git repository.",
      },
      "false",
    ],
    [
      "shown while status fails, so the tab can offer Retry",
      { id: "env-1" },
      { outcome: "failed" as const, message: "Host is offline." },
      "true",
    ],
  ])("is %s", async (_label, environment, row, visible) => {
    renderSlot(
      { component: VisibilityProbe },
      { threadId: "thr-1", environment },
      {
        rpc: { ...RPC, status: statusRows(row) } as PluginRpcTestHandlers<
          typeof gitRpcContract
        >,
        experimental_rpcContract: gitRpcContract,
        pluginId: "bb--git",
        appContext: threadContext(),
      },
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(visible),
    );
  });
});

function serverThread(
  workEnvironmentIds: readonly string[],
): Record<string, ExperimentalThreadState> {
  return {
    "thr-1": {
      status: "ready",
      thread: {
        ...makeThreadWithRuntime({ id: "thr-1", environmentId: null }),
        workEnvironmentIds,
      },
    },
  };
}

interface WorktreeFixture {
  tag: string;
  unavailableLabel?: string;
}

const WORKTREES: Readonly<Record<string, WorktreeFixture>> = {
  "env-new": { tag: "app/bb/new" },
  "env-old": { tag: "app/bb/old" },
  "env-paused": { tag: "Sandbox:app/bb/api", unavailableLabel: "Paused" },
};

function worktrees(): Record<string, ExperimentalEnvironmentState> {
  return Object.fromEntries(
    Object.entries(WORKTREES).map(
      ([id, fixture]): [string, ExperimentalEnvironmentState] => [
        id,
        {
          status: "ready",
          environment: {
            ...makeEnvironment({
              id,
              path: `/work/${id}/app`,
              branchName: fixture.tag
                .replace(/^.*:/, "")
                .replace(/^[^/]*\//, ""),
            }),
            label: "Worktree",
            workspaceTag: fixture.tag,
            unavailableLabel: fixture.unavailableLabel ?? null,
            host: null,
          },
        },
      ],
    ),
  );
}

function serverThreadOptions(
  workEnvironmentIds: readonly string[],
  rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {},
) {
  return {
    rpc: { ...RPC, ...rpc } as PluginRpcTestHandlers<typeof gitRpcContract>,
    experimental_rpcContract: gitRpcContract,
    pluginId: "bb--git",

    appContext: threadContext(serverThread(workEnvironmentIds)),
    environments: worktrees(),
  };
}

function renderServerThreadTab(workEnvironmentIds: readonly string[]) {
  return renderSlot(
    { component: DiffTab },
    { threadId: "thr-1", environment: null },
    serverThreadOptions(workEnvironmentIds),
  );
}

interface RecordedRpcCalls {
  rpcCalls: readonly { method: string; input: unknown }[];
}

function callsAbout(
  rendered: RecordedRpcCalls,
  environmentId: string,
): readonly { method: string; input: unknown }[] {
  return rendered.rpcCalls.filter((call) =>
    JSON.stringify(call.input).includes(`"${environmentId}"`),
  );
}

function filesReadFor(
  rendered: RecordedRpcCalls,
  environmentId: string,
): boolean {
  return callsAbout(rendered, environmentId).some(
    (call) => call.method === "files",
  );
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("a thread that runs in no environment", () => {
  it("shows the diff of its first worktree, and of the one picked in the tab's own selector", async () => {
    const Tab = createDiffTab(({ input }) => (
      <span>Actions for {input.environmentId}</span>
    ));
    const rendered = renderSlot(
      { component: Tab },
      { threadId: "thr-1", environment: null },
      serverThreadOptions(["env-new", "env-old"]),
    );
    expect(await screen.findByText("Actions for env-new")).toBeTruthy();
    await waitFor(() => expect(filesReadFor(rendered, "env-new")).toBe(true));
    expect(filesReadFor(rendered, "env-old")).toBe(false);
    const selector = screen.getByRole("button", { name: "Worktree" });
    expect(selector.textContent).toBe("bb/new");

    fireEvent.keyDown(selector, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "bb/old" }));

    await waitFor(() => expect(filesReadFor(rendered, "env-old")).toBe(true));
    expect(await screen.findByText("Actions for env-old")).toBeTruthy();
    expect(screen.queryByText("Actions for env-new")).toBeNull();
    expect(screen.getByRole("button", { name: "Worktree" }).textContent).toBe(
      "bb/old",
    );
  });

  it("offers no selector for a single worktree", async () => {
    const rendered = renderServerThreadTab(["env-old"]);
    await waitFor(() => expect(filesReadFor(rendered, "env-old")).toBe(true));
    expect(screen.queryByRole("button", { name: "Worktree" })).toBeNull();
  });

  it("says why a worktree on a paused machine is not shown, and asks its machine nothing", async () => {
    const rendered = renderServerThreadTab(["env-paused"]);
    expect(await screen.findByText("Paused")).toBeTruthy();
    await settle();
    expect(rendered.rpcCalls).toEqual([]);
  });

  it("reads only the available worktree when the other one's machine is paused", async () => {
    const rendered = renderServerThreadTab(["env-new", "env-paused"]);
    await waitFor(() => expect(filesReadFor(rendered, "env-new")).toBe(true));
    await settle();
    expect(callsAbout(rendered, "env-paused")).toEqual([]);
  });

  it("draws nothing and reads nothing when it has no worktree", async () => {
    const rendered = renderServerThreadTab([]);
    await settle();
    expect(rendered.container.textContent).toBe("");
    expect(rendered.rpcCalls).toEqual([]);
  });

  it.each([
    ["shown for a worktree that is a git workspace", ["env-new"], "true"],
    ["shown for several worktrees", ["env-old", "env-paused"], "true"],
    ["shown for a worktree on a paused machine", ["env-paused"], "true"],
    ["hidden when it has no worktree", [], "false"],
  ])("has the Diff tab %s", async (_label, workEnvironmentIds, visible) => {
    const rendered = renderSlot(
      { component: VisibilityProbe },
      { threadId: "thr-1", environment: null },
      serverThreadOptions(workEnvironmentIds),
    );
    await settle();
    expect(screen.getByRole("status").textContent).toBe(visible);
    expect(callsAbout(rendered, "env-old")).toEqual([]);
    expect(callsAbout(rendered, "env-paused")).toEqual([]);
  });

  it("says so in the tab when its only worktree holds no git repository", async () => {
    renderSlot(
      { component: DiffTab },
      { threadId: "thr-1", environment: null },
      serverThreadOptions(["env-new"], {
        status: statusRows({
          outcome: "not_applicable",
          reason: "non_git_environment",
          message: "Not a git repository.",
        }),
        repos: () => ({ repos: [] }),
      }),
    );
    expect(
      await screen.findByText("No git repository in this worktree."),
    ).toBeTruthy();
  });
});

describe("DiffTab", () => {
  const viewport = () => {
    const toggle = screen.getByRole("button", { name: "Collapse a.ts" });
    const element = toggle.closest(".overflow-y-auto");
    if (!element) throw new Error("Missing diff scroll container");
    return element;
  };

  it("starts at the first file when switching from all to uncommitted changes", async () => {
    renderTab({
      status: statusRows({
        outcome: "available",
        workspace: makeWorkspaceStatus({
          workingTree: makeWorkspaceWorkingTree({
            fileCount: 1,
            hasUncommittedChanges: true,
            state: "dirty_uncommitted",
          }),
        }),
      }),
      files: ({ target }) => ({
        outcome: "available",
        files: (target.type === "all" ? ["a.ts", "b.ts"] : ["a.ts"]).map(
          (path) => makeDiffFileEntry({ path, loadMode: "on_demand" }),
        ),
        truncated: false,
        shortstat: "",
        mergeBaseRef: null,
        initialPatches: [],
        repos: [],
      }),
    });
    const committed = await screen.findByRole("button", {
      name: "Collapse b.ts",
    });
    viewport().scrollTop = 400;
    fireEvent.keyDown(screen.getByRole("button", { name: "All changes" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Uncommitted changes" }),
    );
    await waitFor(() => expect(committed.isConnected).toBe(false));
    expect(viewport().scrollTop).toBe(0);
  });

  it("restores filename search only for the returning environment", async () => {
    const open = (environmentId: string, jumpPath?: string) =>
      renderTab(
        {
          files: () => ({
            outcome: "available",
            files: ["main.rs", "theme.css"].map((path) =>
              makeDiffFileEntry({ path, loadMode: "on_demand" }),
            ),
            truncated: false,
            shortstat: "",
            mergeBaseRef: null,
            initialPatches: [],
            repos: [],
          }),
        },
        {
          environmentId,
          experimental_fixedTabTarget: jumpPath
            ? { tabId: "diff", target: { kind: "file", path: jumpPath } }
            : undefined,
        },
      );
    const search = "Filter changed files by path";
    const first = open("env-search-a");
    await screen.findByRole("button", { name: "Collapse theme.css" });
    fireEvent.click(screen.getByRole("button", { name: "Search filenames" }));
    fireEvent.change(screen.getByLabelText(search), {
      target: { value: "*.rs" },
    });
    expect(
      screen.queryByRole("button", { name: "Collapse theme.css" }),
    ).toBeNull();
    first.unmount();

    const other = open("env-search-b");
    await screen.findByRole("button", { name: "Collapse theme.css" });
    expect(screen.queryByLabelText(search)).toBeNull();
    other.unmount();

    const jump = open("env-search-a", "theme.css");
    await screen.findByRole("button", { name: "Collapse theme.css" });
    expect(screen.queryByLabelText(search)).toBeNull();
    jump.unmount();

    const back = open("env-search-a");
    await screen.findByRole("button", { name: "Collapse main.rs" });
    expect({
      query: screen.queryByLabelText(search)?.getAttribute("value"),
      cssVisible: !!screen.queryByRole("button", {
        name: "Collapse theme.css",
      }),
    }).toEqual({ query: "*.rs", cssVisible: false });
    expect(document.activeElement).not.toBe(screen.getByLabelText(search));
    fireEvent.keyDown(screen.getByLabelText(search), { key: "Escape" });
    back.unmount();

    open("env-search-a");
    await screen.findByRole("button", { name: "Collapse theme.css" });
    expect(screen.queryByLabelText(search)).toBeNull();
  });

  it("shows the status failure and retries the status read", async () => {
    const rendered = renderTab(
      {
        status: statusRows({ outcome: "failed", message: "Host is offline." }),
      },
      { environmentId: "env-initial-status-failure" },
    );
    expect(await screen.findByText("Host is offline.")).toBeTruthy();
    const reads = () =>
      rendered.rpcCalls.filter((call) => call.method === "status").length;
    const before = reads();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("reads no file list while the tab is not showing", async () => {
    const rendered = renderTab({}, { tabVisible: false });
    await waitFor(() =>
      expect(rendered.rpcCalls.some((call) => call.method === "status")).toBe(
        true,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(rendered.rpcCalls.some((call) => call.method === "files")).toBe(
      false,
    );
  });

  it("requests files with the merge base from its status read", async () => {
    const rendered = renderTab();
    await waitFor(() =>
      expect(
        rendered.rpcCalls.find((call) => call.method === "files")?.input,
      ).toMatchObject({ target: { type: "all" } }),
    );
  });

  it.each([
    [true, 1],
    [false, 0],
  ])(
    "shows Open in editor only where this client can open files (%s)",
    async (canOpenFileExternally, buttons) => {
      renderTab(
        {
          files: () => ({
            outcome: "available",
            files: [makeDiffFileEntry({ path: "a.ts", revision: "rev-a" })],
            truncated: false,
            shortstat: "",
            mergeBaseRef: null,
            initialPatches: [],
            repos: [],
          }),
          patches: ({ keys }) =>
            Object.fromEntries(
              keys.map((key) => [
                key,
                {
                  outcome: "available" as const,
                  patch: { path: "a.ts", patch: "", truncated: false },
                },
              ]),
            ),
        },
        {
          canOpenFileExternally: (target) =>
            canOpenFileExternally &&
            target.kind === "workspace" &&
            target.path.length > 0,
        },
      );
      await waitFor(() =>
        expect(
          screen.queryAllByRole("button", { name: "Open a.ts in editor" }),
        ).toHaveLength(buttons),
      );
    },
  );

  describe("opening a file from outside the panel", () => {
    const filesWithA = () => ({
      outcome: "available" as const,
      files: [makeDiffFileEntry({ path: "a.ts", revision: "rev-a" })],
      truncated: false,
      shortstat: "",
      mergeBaseRef: null,
      initialPatches: [],
      repos: [],
    });
    const previewCalls = (rendered: ReturnType<typeof renderTab>) =>
      rendered.navigateCalls.filter(
        (call) => call.method === "experimental_openFilePreview",
      );

    it("opens the file preview when the requested file has no diff", async () => {
      const rendered = renderTab(
        { files: filesWithA },
        {
          experimental_fixedTabTarget: {
            tabId: "diff",
            target: { kind: "file", path: "notes/ignored.md" },
          },
        },
      );
      await waitFor(() =>
        expect(previewCalls(rendered)).toEqual([
          {
            method: "experimental_openFilePreview",
            options: {
              target: {
                kind: "workspace",
                environmentId: "env-1",
                path: "notes/ignored.md",
              },
              location: null,
            },
          },
        ]),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(previewCalls(rendered)).toHaveLength(1);
    });

    it.each(["modified", "viewed", "deleted", "cancelled"] as const)(
      "handles a %s jump outside the saved extension filter",
      async (kind) => {
        const environmentId = `env-filtered-jump-${kind}`;
        const file = (path: string, deleted = false) =>
          makeDiffFileEntry({
            path,
            changeKind: deleted ? "deleted" : "modified",
            loadMode: "on_demand",
          });
        const target = file("README.md", kind === "deleted");
        const done = file("done.ts");
        const files = [
          file("a.ts"),
          target,
          file("style.css"),
          done,
          file("old.ts", true),
        ];
        const rpc = {
          files: () => ({ ...filesWithA(), files }),
          viewed: () => ({
            files: (kind === "viewed" ? [done, target] : [done]).map(
              ({ path, revision }) => ({ path, revision }),
            ),
          }),
        };
        const toggleFilter = async (name: RegExp) => {
          fireEvent.keyDown(
            screen.getByRole("button", { name: "Filter files" }),
            { key: "Enter" },
          );
          const item = await screen.findByRole("menuitemcheckbox", { name });
          fireEvent.click(item);
          fireEvent.keyDown(item, { key: "Escape" });
          await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
        };
        const waitForViewed = () =>
          waitFor(() => {
            expect(
              screen
                .getByRole("checkbox", { name: "Viewed a.ts" })
                .hasAttribute("disabled"),
            ).toBe(false);
          });
        const first = renderTab(rpc, { environmentId });
        await waitForViewed();
        await toggleFilter(/\.ts/);
        await toggleFilter(/Viewed files/);
        await toggleFilter(/Deleted files/);
        expect(screen.queryByText(/README\.md/)).toBeNull();
        first.unmount();

        const delayed = createDeferredPromise<void>();
        const jump = renderTab(
          {
            ...rpc,
            viewed: async () => {
              await delayed.promise;
              return rpc.viewed();
            },
          },
          {
            environmentId,
            experimental_fixedTabTarget: {
              tabId: "diff",
              target: { kind: "file", path: target.path },
            },
          },
        );
        await screen.findByRole("checkbox", { name: "Viewed a.ts" });
        expect(viewport().scrollTop).toBe(0);
        if (kind === "cancelled") {
          fireEvent.wheel(viewport());
          viewport().scrollTop = 15;
        }
        delayed.resolve();
        await waitForViewed();
        expect(viewport().scrollTop).toBe(kind === "cancelled" ? 15 : 40);
        expect(screen.getByText(/README\.md/)).toBeTruthy();
        expect(screen.getByText(/a\.ts/)).toBeTruthy();
        expect(screen.queryByText(/style\.css/)).toBeNull();
        expect(Boolean(screen.queryByText(/done\.ts/))).toBe(kind === "viewed");
        expect(Boolean(screen.queryByText(/old\.ts/))).toBe(kind === "deleted");
        expect(previewCalls(jump)).toEqual([]);
        await toggleFilter(/\.css/);
        jump.unmount();

        renderTab(rpc, { environmentId });
        await waitForViewed();
        expect(screen.getByText(/style\.css/)).toBeTruthy();
        expect(screen.queryByText(/README\.md|done\.ts|old\.ts/)).toBeNull();
      },
    );

    it("stays on the diff when the requested file has changes", async () => {
      const rendered = renderTab(
        { files: filesWithA },
        {
          experimental_fixedTabTarget: {
            tabId: "diff",
            target: { kind: "file", path: "a.ts" },
          },
        },
      );
      await waitFor(() =>
        expect(rendered.rpcCalls.some((call) => call.method === "files")).toBe(
          true,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(previewCalls(rendered)).toEqual([]);
    });
  });

  describe("subdirectory environment", () => {
    it("opens workspace-relative targets for files inside the subdirectory and host targets for files outside", async () => {
      const copiedPaths: string[] = [];
      const rendered = renderTab(
        {
          files: () => ({
            outcome: "available",
            files: [
              makeDiffFileEntry({
                path: "frontend/src/App.vue",
                revision: "rev-fe",
              }),
              makeDiffFileEntry({
                path: "backend/api.py",
                revision: "rev-be",
              }),
            ],
            truncated: false,
            shortstat: "",
            mergeBaseRef: null,
            initialPatches: [],
            repos: [
              {
                label: "",
                rootPath: "/work/app",
                source: "main",
                error: null,
              },
            ],
          }),
          patches: ({ keys }) =>
            Object.fromEntries(
              keys.map((key) => {
                const path = JSON.parse(key)[3] as string;
                return [
                  key,
                  {
                    outcome: "available" as const,
                    patch: { path, patch: "", truncated: false },
                  },
                ];
              }),
            ),
        },
        {
          environmentId: "env-sub",
          details: { path: "/work/app/frontend", hostId: "host-1" },
          experimental_copyToClipboard: async ({ text }) => {
            copiedPaths.push(text);
            return true;
          },
          canOpenFileExternally: (target) =>
            (target.kind === "workspace" && target.path === "src/App.vue") ||
            (target.kind === "host" &&
              target.hostId === "host-1" &&
              target.path === "/work/app/backend/api.py"),
        },
      );

      const frontendEditorBtn = await screen.findByRole("button", {
        name: "Open frontend/src/App.vue in editor",
      });
      const backendEditorBtn = await screen.findByRole("button", {
        name: "Open backend/api.py in editor",
      });

      fireEvent.click(
        screen.getByRole("button", {
          name: /^\u200e?frontend\/src\/App\.vue\u200e?$/u,
        }),
      );
      fireEvent.click(frontendEditorBtn);
      fireEvent.click(
        screen.getByRole("button", {
          name: /^\u200e?backend\/api\.py\u200e?$/u,
        }),
      );
      fireEvent.click(backendEditorBtn);
      fireEvent.click(
        screen.getByRole("button", {
          name: "Copy path for frontend/src/App.vue",
        }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Copy path for backend/api.py" }),
      );

      expect(rendered.navigateCalls).toEqual([
        {
          method: "experimental_openFilePreview",
          options: {
            target: {
              kind: "workspace",
              environmentId: "env-sub",
              path: "src/App.vue",
            },
            location: null,
          },
        },
        {
          method: "experimental_openFileExternally",
          options: {
            target: {
              kind: "workspace",
              environmentId: "env-sub",
              path: "src/App.vue",
            },
            location: null,
          },
        },
        {
          method: "experimental_openFilePreview",
          options: {
            target: {
              kind: "host",
              hostId: "host-1",
              path: "/work/app/backend/api.py",
            },
            location: null,
          },
        },
        {
          method: "experimental_openFileExternally",
          options: {
            target: {
              kind: "host",
              hostId: "host-1",
              path: "/work/app/backend/api.py",
            },
            location: null,
          },
        },
      ]);
      expect(copiedPaths).toEqual([
        "/work/app/frontend/src/App.vue",
        "/work/app/backend/api.py",
      ]);
    });
  });
});
