// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import {
  FileRenderer,
  type FileContents,
  type FileOptions,
} from "@pierre/diffs";
import type { WorkerPoolManager, WorkerStats } from "@pierre/diffs/worker";
import { type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyFixedPanelTabsState,
  createWorkspaceFilePreviewFixedPanelTab,
  type FixedPanelTabsState,
  getActiveSecondaryPanelTab,
  openSecondaryPanelTabInState,
} from "@bb/client-core";
import { PluginSourceCode } from "@/components/plugin/PluginSourceCode";
import { SOURCE_CODE_MAX_LINES } from "./source-code-budget";
import { FilePreview } from "@/components/secondary-panel/FilePreview";
import {
  PierreWorkerPoolGateContext,
  type PierreWorkerPoolGate,
} from "@/lib/pierre-worker-pool-gate";
import { settleLazyModules } from "@/test/lazy-modules";

type CachedFileEntry = NonNullable<
  ReturnType<WorkerPoolManager["getFileResultCache"]>
>;
type FileResult = CachedFileEntry["result"];
type FileRenderOptions = ReturnType<WorkerPoolManager["getFileRenderOptions"]>;

function buildLineAstResult(contents: string): FileResult {
  const rawLines = contents.length === 0 ? [""] : contents.split("\n");
  if (rawLines.length > 1 && rawLines.at(-1) === "") {
    rawLines.pop();
  }
  return {
    code: rawLines.map((line, index) => ({
      type: "element",
      tagName: "span",
      properties: { "data-line": String(index + 1) },
      children: [{ type: "text", value: line }],
    })),
    themeStyles: "",
    baseThemeType: undefined,
  };
}

function extractRenderedText(node: unknown): string {
  if (typeof node !== "object" || node === null) return "";
  if ("value" in node && typeof node.value === "string") {
    return node.value;
  }
  if ("children" in node && Array.isArray(node.children)) {
    return node.children.map(extractRenderedText).join("");
  }
  return "";
}

const pierreHarness = vi.hoisted(() => {
  const fileCache = new Map<string, CachedFileEntry>();
  const recordedFiles: FileContents[] = [];

  const stats: WorkerStats = {
    activeTasks: 0,
    busyWorkers: 0,
    configuredWorkers: 1,
    diffCacheSize: 0,
    failedWorkerSlots: 0,
    fileCacheSize: 0,
    managerState: "initialized",
    queuedTasks: 0,
    readyWorkers: 1,
    retryingWorkerSlots: 0,
    themeSubscribers: 0,
    totalWorkers: 1,
    workersFailed: false,
  };

  let renderOptions: FileRenderOptions = {
    theme: { dark: "pierre-dark", light: "pierre-light" },
    useTokenTransformer: false,
    tokenizeMaxLineLength: 1000,
  };

  const workerPool = {
    isWorkingPool: () => true,
    shouldHighlightOnMainThread: () => false,
    didHighlightFail: () => false,
    renderWhenLocalThemeLoads: () => false,
    cancelLocalThemeRender: () => undefined,
    getFileRenderOptions: () => renderOptions,
    getFileResultCache: (file: FileContents) =>
      file.cacheKey != null ? fileCache.get(file.cacheKey) : undefined,
    getPlainFileAST: (file: FileContents) => buildLineAstResult(file.contents),
    highlightFileAST: (
      instance: {
        onHighlightSuccess: (
          file: FileContents,
          result: FileResult,
          options: FileRenderOptions,
        ) => void;
      },
      file: FileContents,
    ) => {
      const result = buildLineAstResult(file.contents);
      if (file.cacheKey != null) {
        fileCache.set(file.cacheKey, { result, options: renderOptions });
        stats.fileCacheSize = fileCache.size;
      }
      instance.onHighlightSuccess(file, result, renderOptions);
    },
    cleanUpTasks: () => undefined,
    subscribeToStatChanges: (callback: (next: WorkerStats) => void) => {
      callback({ ...stats });
      return () => undefined;
    },
  };

  return {
    fileCache,
    recordedFiles,
    workerPool,
    setRenderOptions: (options: FileOptions<undefined, undefined>) => {
      renderOptions = {
        theme: options.theme ?? { dark: "pierre-dark", light: "pierre-light" },
        useTokenTransformer: false,
        tokenizeMaxLineLength: 1000,
      };
    },
    reset: () => {
      fileCache.clear();
      recordedFiles.length = 0;
      stats.fileCacheSize = 0;
    },
  };
});

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");

  return {
    File: ({
      file,
      options,
    }: {
      file: FileContents;
      options: FileOptions<undefined, undefined>;
    }) => {
      pierreHarness.recordedFiles.push(file);
      pierreHarness.setRenderOptions(options);
      const renderer = new FileRenderer(
        options,
        undefined,
        undefined,
        pierreHarness.workerPool as unknown as WorkerPoolManager,
      );
      const output = renderer.renderFile(file);
      const renderedLines =
        output?.column.map((row) => extractRenderedText(row.content)) ?? [];
      return React.createElement(
        "pre",
        { "data-testid": "pierre-file" },
        renderedLines.join("\n"),
      );
    },
    WorkerPoolContext: React.createContext(undefined),
    useWorkerPool: () => pierreHarness.workerPool,
    VirtualizerContext: React.createContext(undefined),
  };
});

function WorkerPoolWrapper({ children }: { children: ReactNode }) {
  const gate: PierreWorkerPoolGate = {
    ready: true,
    pool: pierreHarness.workerPool as unknown as WorkerPoolManager,
    request: () => undefined,
  };
  return (
    <PierreWorkerPoolGateContext.Provider value={gate}>
      {children}
    </PierreWorkerPoolGateContext.Provider>
  );
}

function renderWithWorkerPool(ui: ReactElement) {
  return render(ui, { wrapper: WorkerPoolWrapper });
}

function makeLines(prefix: string, count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `const ${prefix}_${index + 1} = ${index + 1};`,
  ).join("\n");
}

beforeEach(() => {
  pierreHarness.reset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BbSourceCode cache key isolation", () => {
  it("renders sequential snippets of varying lengths sharing a path with distinct cache keys", async () => {
    const sharedPath = "src/actions/handler.ts";
    const snippets = [
      makeLines("first", 9),
      makeLines("second", 8),
      makeLines("third", 8),
      makeLines("fourth", 4),
      makeLines("fifth", 11),
    ];

    for (const snippet of snippets) {
      const view = renderWithWorkerPool(
        <PluginSourceCode path={sharedPath} content={snippet} />,
      );
      await settleLazyModules();
      const rendered = await screen.findByTestId("pierre-file");
      expect(rendered.textContent).toBe(snippet);
      view.unmount();
    }

    const keys = pierreHarness.recordedFiles.map((file) => file.cacheKey);
    expect(new Set(keys).size).toBe(snippets.length);
  });

  it("does not collide on file.name when FilePreview renders files without an explicit cacheKey", async () => {
    const shorter = makeLines("skillA", 4);
    const longer = makeLines("skillB", 11);

    const firstView = renderWithWorkerPool(
      <FilePreview
        headerMode="none"
        path="skills/a/scripts/run.ts"
        state={{
          kind: "ready",
          file: { name: "run.ts", contents: shorter },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(
      shorter,
    );
    firstView.unmount();

    const secondView = renderWithWorkerPool(
      <FilePreview
        headerMode="none"
        path="skills/b/scripts/run.ts"
        state={{
          kind: "ready",
          file: { name: "run.ts", contents: longer },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(longer);
    secondView.unmount();
  });
});

describe("BbSourceCode line count", () => {
  it.each([
    ["no final newline", ""],
    ["a final newline", "\n"],
    ["a final CRLF", "\r\n"],
  ])("renders one row per line for a file with %s", async (_name, ending) => {
    const lines = makeLines("eof", 5);
    renderWithWorkerPool(
      <PluginSourceCode path="src/eof.ts" content={lines + ending} />,
    );
    await settleLazyModules();

    const rendered = await screen.findByTestId("pierre-file");
    expect(rendered.textContent?.split("\n")).toHaveLength(5);
    expect(rendered.textContent).toBe(lines);
  });
});

it("reveals the same workspace line again on reopen, not on rerender", async () => {
  const file = { name: "cart.ts", contents: makeLines("cart", 80) };
  const openLine = (state = createEmptyFixedPanelTabsState()) =>
    openSecondaryPanelTabInState({
      state,
      tab: createWorkspaceFilePreviewFixedPanelTab({
        environmentId: "env",
        projectId: null,
        tab: {
          path: "src/cart.ts",
          source: { kind: "working-tree" },
          statusLabel: null,
          lineRange: { startLineNumber: 41, endLineNumber: 41 },
        },
      }),
    });
  const preview = (state: FixedPanelTabsState) => {
    const tab = getActiveSecondaryPanelTab(state);
    if (tab?.kind !== "workspace-file-preview")
      throw new Error("Expected workspace preview");
    return (
      <FilePreview
        headerMode="none"
        path={tab.path}
        state={{
          kind: "ready",
          file,
          lineRange: tab.lineRange,
          textPreviewKind: null,
        }}
      />
    );
  };

  const first = openLine();
  const view = renderWithWorkerPool(preview(first));
  await settleLazyModules();
  const viewport = (
    await screen.findByTestId("pierre-file")
  ).closest<HTMLElement>("[data-bb-source-code-viewport]");
  if (!viewport) throw new Error("Expected source viewport");
  expect(viewport.scrollTop).toBeGreaterThan(0);

  viewport.scrollTop = 0;
  view.rerender(preview(first));
  expect(viewport.scrollTop).toBe(0);

  const reopened = openLine(first);
  expect(reopened.secondary.tabs).toHaveLength(1);
  view.rerender(preview(reopened));
  expect(viewport.scrollTop).toBeGreaterThan(0);
});

describe("PluginSourceCode highlight scrolling", () => {
  it.each([
    { name: "within the preview", line: 40 },
    { name: "beyond the preview", line: SOURCE_CODE_MAX_LINES + 1 },
  ])("scrolls to a highlighted line $name", async ({ line }) => {
    const content = makeLines("highlight", line + 1);
    const snippet = () => (
      <PluginSourceCode
        path="src/highlight.ts"
        content={content}
        highlightedLines={{ start: line, end: line }}
      />
    );
    const view = renderWithWorkerPool(snippet());

    await settleLazyModules();
    const file = await screen.findByTestId("pierre-file");
    const viewport = file.closest<HTMLElement>(
      "[data-bb-source-code-viewport]",
    );
    if (!viewport) throw new Error("Expected source viewport");
    expect(viewport.scrollTop).toBeGreaterThan(0);
    viewport.scrollTop = 0;
    view.rerender(snippet());
    expect(viewport.scrollTop).toBe(0);
    expect(file.textContent?.split("\n").at(-1)).toBe(
      `const highlight_${line + 1} = ${line + 1};`,
    );
  });
});
