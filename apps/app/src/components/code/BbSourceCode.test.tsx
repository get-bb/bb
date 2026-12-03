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
import { PluginSourceCode } from "@/components/plugin/PluginSourceCode";
import { FilePreview } from "@/components/secondary-panel/FilePreview";
import {
  PierreWorkerPoolGateContext,
  type PierreWorkerPoolGate,
} from "@/lib/pierre-worker-pool-gate";
import { settleLazyModules } from "@/test/lazy-modules";
import BbSourceCode from "./BbSourceCode";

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
  let mountCount = 0;

  const stats: WorkerStats = {
    activeTasks: 0,
    busyWorkers: 0,
    diffCacheSize: 0,
    fileCacheSize: 0,
    managerState: "initialized",
    queuedTasks: 0,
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
    nextMountId: () => {
      mountCount += 1;
      return mountCount;
    },
    setRenderOptions: (options: FileOptions<undefined>) => {
      renderOptions = {
        theme: options.theme ?? { dark: "pierre-dark", light: "pierre-light" },
        useTokenTransformer: false,
        tokenizeMaxLineLength: 1000,
      };
    },
    reset: () => {
      fileCache.clear();
      recordedFiles.length = 0;
      mountCount = 0;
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
      options: FileOptions<undefined>;
    }) => {
      const [instanceId] = React.useState(() => pierreHarness.nextMountId());
      pierreHarness.recordedFiles.push(file);
      pierreHarness.setRenderOptions(options);
      const renderer = new FileRenderer(
        options,
        undefined,
        pierreHarness.workerPool as unknown as WorkerPoolManager,
      );
      const output = renderer.renderFile(file);
      const renderedLines =
        output?.contentAST.map((lineNode) => extractRenderedText(lineNode)) ??
        [];
      return React.createElement(
        "pre",
        {
          "data-testid": "pierre-file",
          "data-instance-id": String(instanceId),
        },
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
  it("renders a longer snippet after a shorter one at the same path without crashing", async () => {
    const sharedPath = "src/actions/handler.ts";
    const shorter = makeLines("short", 4);
    const longer = makeLines("long", 11);

    const firstView = renderWithWorkerPool(
      <PluginSourceCode path={sharedPath} content={shorter} />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(
      shorter,
    );
    firstView.unmount();

    const secondView = renderWithWorkerPool(
      <PluginSourceCode path={sharedPath} content={longer} />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(longer);
    secondView.unmount();
  });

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

  it("renders the newer shorter snippet instead of stale cached lines for the same path", async () => {
    const sharedPath = "src/example.ts";
    const longer = makeLines("longer", 9);
    const shorter = makeLines("shorter", 4);

    const firstView = renderWithWorkerPool(
      <PluginSourceCode path={sharedPath} content={longer} />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(longer);
    firstView.unmount();

    const secondView = renderWithWorkerPool(
      <PluginSourceCode path={sharedPath} content={shorter} />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(
      shorter,
    );
    secondView.unmount();
  });

  it("distinguishes same-path snippets that have the same line count and character length", async () => {
    const sharedPath = "src/equal-length.ts";
    const first = makeLines("alpha", 8);
    const second = makeLines("bravo", 8);
    expect(second.length).toBe(first.length);

    const firstView = renderWithWorkerPool(
      <PluginSourceCode path={sharedPath} content={first} />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(first);
    firstView.unmount();

    const secondView = renderWithWorkerPool(
      <PluginSourceCode path={sharedPath} content={second} />,
    );
    await settleLazyModules();
    expect((await screen.findByTestId("pierre-file")).textContent).toBe(second);
    secondView.unmount();
  });

  it("remounts PierreFile with a new cache key only when content changes at the same path", async () => {
    const firstContent = makeLines("v1", 4);
    const secondContent = makeLines("v2", 11);

    const view = renderWithWorkerPool(
      <BbSourceCode
        path="src/same.ts"
        content={firstContent}
        overflow="scroll"
        highlightedLines={null}
      />,
    );
    const firstNode = await screen.findByTestId("pierre-file");
    const firstInstanceId = firstNode.dataset.instanceId;
    expect(firstNode.textContent).toBe(firstContent);

    view.rerender(
      <BbSourceCode
        path="src/same.ts"
        content={firstContent}
        overflow="scroll"
        highlightedLines={null}
      />,
    );
    expect((await screen.findByTestId("pierre-file")).dataset.instanceId).toBe(
      firstInstanceId,
    );

    view.rerender(
      <BbSourceCode
        path="src/same.ts"
        content={secondContent}
        overflow="scroll"
        highlightedLines={null}
      />,
    );

    const secondNode = await screen.findByTestId("pierre-file");
    expect(secondNode.dataset.instanceId).not.toBe(firstInstanceId);
    expect(secondNode.textContent).toBe(secondContent);
  });

  it("assigns distinct cache keys when identical content is rendered under different paths", async () => {
    const content = "x = 1";

    const tsView = renderWithWorkerPool(
      <BbSourceCode
        path="snippet.ts"
        content={content}
        overflow="scroll"
        highlightedLines={null}
      />,
    );
    await screen.findByTestId("pierre-file");
    const tsCacheKey = pierreHarness.recordedFiles.at(-1)?.cacheKey;
    tsView.unmount();

    const pyView = renderWithWorkerPool(
      <BbSourceCode
        path="snippet.py"
        content={content}
        overflow="scroll"
        highlightedLines={null}
      />,
    );
    await screen.findByTestId("pierre-file");
    const pyCacheKey = pierreHarness.recordedFiles.at(-1)?.cacheKey;
    pyView.unmount();

    expect(tsCacheKey).toBeTruthy();
    expect(pyCacheKey).toBeTruthy();
    expect(pyCacheKey).not.toBe(tsCacheKey);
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
