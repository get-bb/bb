// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { act, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FilePreview,
  buildCsvPreviewData,
  getCsvTruncationNote,
} from "./FilePreview";
import { SOURCE_CODE_MAX_LINES } from "@/components/code/source-code-budget";
import { SecondaryPanelFilePreview } from "./ThreadStorageFilePreview";
import { FilePreviewRenderPreviewContext } from "./filePreviewRenderPreviewContext";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { HttpError } from "@/lib/api";
import { BbHttpError } from "@bb/sdk/browser";
import {
  PierreWorkerPoolGateContext,
  type PierreWorkerPoolGate,
} from "@/lib/pierre-worker-pool-gate";
import { settleLazyModules } from "@/test/lazy-modules";

interface MockPierreFileProps {
  file: {
    cacheKey?: string;
    contents: string;
    name: string;
  };
  selectedLines?: {
    end: number;
    start: number;
  } | null;
}

const pierreMock = vi.hoisted(() => {
  interface WorkerStats {
    activeTasks: number;
    busyWorkers: number;
    diffCacheSize: number;
    fileCacheSize: number;
    managerState: "waiting" | "initializing" | "initialized";
    queuedTasks: number;
    themeSubscribers: number;
    totalWorkers: number;
    workersFailed: boolean;
  }

  type StatsCallback = (stats: WorkerStats) => void;

  function createStats(overrides: Partial<WorkerStats> = {}): WorkerStats {
    return {
      activeTasks: 0,
      busyWorkers: 0,
      diffCacheSize: 0,
      fileCacheSize: 0,
      managerState: "initialized",
      queuedTasks: 0,
      themeSubscribers: 0,
      totalWorkers: 1,
      workersFailed: false,
      ...overrides,
    };
  }

  const state = {
    cachedFileKeys: new Set<string>(),
    initialStats: createStats(),
    lastFile: null as MockPierreFileProps["file"] | null,
    mountCount: 0,
    renderCount: 0,
    statsCallback: null as StatsCallback | null,
    unsubscribe: vi.fn(),
  };

  return {
    state,
    workerPool: {
      subscribeToStatChanges: vi.fn((callback: StatsCallback) => {
        state.statsCallback = callback;
        callback(state.initialStats);
        return state.unsubscribe;
      }),
      getFileResultCache: vi.fn((file: MockPierreFileProps["file"]) =>
        file.cacheKey && state.cachedFileKeys.has(file.cacheKey)
          ? { options: {}, result: {} }
          : undefined,
      ),
    },
    createStats,
  };
});

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");

  return {
    File: ({ file, selectedLines = null }: MockPierreFileProps) => {
      const [instanceId] = React.useState(() => {
        pierreMock.state.mountCount += 1;
        return pierreMock.state.mountCount;
      });
      const hostRef = React.useRef<HTMLElement>(null);
      pierreMock.state.lastFile = file;
      pierreMock.state.renderCount += 1;

      React.useLayoutEffect(() => {
        const host = hostRef.current;
        if (host === null) return;
        const shadowRoot =
          host.shadowRoot ?? host.attachShadow({ mode: "open" });
        const code = document.createElement("code");
        code.dataset.code = "";
        code.scrollLeft = 240;
        code.replaceChildren(
          ...file.contents.split("\n").map((lineContents, index) => {
            const lineNumber = index + 1;
            const line = document.createElement("div");
            line.dataset.line = String(lineNumber);
            line.dataset.lineIndex = String(index);
            line.textContent = lineContents;
            line.getBoundingClientRect = () => ({
              bottom: 718 + index * 18,
              height: 18,
              left: 0,
              right: 800,
              top: 700 + index * 18,
              width: 800,
              x: 0,
              y: 700 + index * 18,
              toJSON: () => ({}),
            });
            line.scrollIntoView = () => {
              code.scrollLeft = 0;
            };
            if (
              selectedLines !== null &&
              lineNumber >= selectedLines.start &&
              lineNumber <= selectedLines.end
            ) {
              line.dataset.selectedLine = "single";
            }
            return line;
          }),
        );
        shadowRoot.replaceChildren(code);
      }, [file.contents, selectedLines]);

      return React.createElement("diffs-container", {
        ref: hostRef,
        "data-instance-id": String(instanceId),
        "data-render-count": String(pierreMock.state.renderCount),
        "data-testid": "pierre-file",
      });
    },
    WorkerPoolContext: React.createContext(undefined),
    useWorkerPool: () => pierreMock.workerPool,
    VirtualizerContext: React.createContext(undefined),
  };
});

function renderWithWorkerPool(ui: ReactElement) {
  const gate: PierreWorkerPoolGate = {
    ready: true,
    pool: pierreMock.workerPool as unknown as NonNullable<
      PierreWorkerPoolGate["pool"]
    >,
    request: () => undefined,
  };
  return render(
    <PierreWorkerPoolGateContext.Provider value={gate}>
      {ui}
    </PierreWorkerPoolGateContext.Provider>,
  );
}

const CSV_TEST_ROW_HEIGHT_PX = 29;
const CSV_TEST_VIEWPORT_HEIGHT_PX = 400;
function mockCsvTableLayout() {
  // The virtualizer measures rows by their offsetHeight and the scroll
  // viewport by its clientHeight (the area inside borders and scrollbars).
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.tagName === "TR"
        ? CSV_TEST_ROW_HEIGHT_PX
        : CSV_TEST_VIEWPORT_HEIGHT_PX;
    },
  );
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(
    function (this: Element) {
      return this.tagName === "TR"
        ? CSV_TEST_ROW_HEIGHT_PX
        : CSV_TEST_VIEWPORT_HEIGHT_PX;
    },
  );
}

describe("FilePreview", () => {
  beforeEach(() => {
    pierreMock.state.cachedFileKeys.clear();
    pierreMock.state.initialStats = pierreMock.createStats();
    pierreMock.state.lastFile = null;
    pierreMock.state.mountCount = 0;
    pierreMock.state.renderCount = 0;
    pierreMock.state.statsCallback = null;
    pierreMock.state.unsubscribe.mockClear();
    pierreMock.workerPool.subscribeToStatChanges.mockClear();
    pierreMock.workerPool.getFileResultCache.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("offers a manual file refresh action", () => {
    const onRefresh = vi.fn();

    render(
      <FilePreview
        path="README.md"
        onRefresh={onRefresh}
        state={{
          kind: "ready",
          file: { name: "README.md", contents: "# Preview" },
          lineRange: null,
          textPreviewKind: "markdown",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Refresh file" }));

    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("disables the manual refresh action while a refresh is running", () => {
    render(
      <FilePreview
        path="README.md"
        onRefresh={() => undefined}
        isRefreshing
        state={{ kind: "loading" }}
      />,
    );

    expect(
      (
        screen.getByRole("button", {
          name: "Refreshing file",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("rerenders the code view when the Pierre worker pool advances", async () => {
    renderWithWorkerPool(
      <FilePreview
        headerMode="none"
        path="apps/app/src/lib/thread-read-state.ts"
        state={{
          kind: "ready",
          file: {
            name: "thread-read-state.ts",
            contents: "export const marker = true;",
          },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );

    await settleLazyModules();
    expect(pierreMock.state.statsCallback).not.toBeNull();
    const renderCountBeforeStatsChange = Number(
      screen.getByTestId("pierre-file").dataset.renderCount,
    );

    act(() => {
      pierreMock.state.statsCallback?.({
        activeTasks: 1,
        busyWorkers: 1,
        diffCacheSize: 0,
        fileCacheSize: 0,
        managerState: "initialized",
        queuedTasks: 0,
        themeSubscribers: 1,
        totalWorkers: 1,
        workersFailed: false,
      });
    });

    await waitFor(() => {
      expect(
        Number(screen.getByTestId("pierre-file").dataset.renderCount),
      ).toBeGreaterThan(renderCountBeforeStatsChange);
    });
  });

  it("waits for the Pierre worker pool before mounting the code view", async () => {
    pierreMock.state.initialStats = pierreMock.createStats({
      activeTasks: 8,
      managerState: "initializing",
    });

    renderWithWorkerPool(
      <FilePreview
        headerMode="none"
        path="apps/app/src/lib/thread-read-state.ts"
        state={{
          kind: "ready",
          file: {
            name: "thread-read-state.ts",
            contents: "export const marker = true;",
          },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );

    await waitFor(() => {
      expect(pierreMock.state.statsCallback).not.toBeNull();
    });
    expect(screen.queryByTestId("pierre-file")).toBeNull();

    act(() => {
      pierreMock.state.statsCallback?.(
        pierreMock.createStats({ managerState: "initialized" }),
      );
    });

    await screen.findByTestId("pierre-file");
  });

  it("scrolls vertically to a target line without changing the horizontal offset", async () => {
    const scrollViewport = document.createElement("div");
    scrollViewport.style.overflowY = "auto";
    scrollViewport.scrollTop = 100;
    scrollViewport.getBoundingClientRect = () => ({
      bottom: 450,
      height: 400,
      left: 0,
      right: 500,
      top: 50,
      width: 500,
      x: 0,
      y: 50,
      toJSON: () => ({}),
    });
    document.body.append(scrollViewport);

    render(
      <FilePreview
        headerMode="none"
        path="apps/app/src/lib/thread-read-state.ts"
        state={{
          kind: "ready",
          file: {
            name: "thread-read-state.ts",
            contents: ["first", "second", "third"].join("\n"),
          },
          lineRange: { startLineNumber: 2, endLineNumber: 2 },
          textPreviewKind: null,
        }}
      />,
      { container: scrollViewport },
    );

    const pierreFile = await screen.findByTestId("pierre-file");
    const codeViewport = scrollViewport.querySelector<HTMLElement>(
      "[data-bb-source-code-viewport]",
    );
    expect(codeViewport).not.toBeNull();
    await waitFor(() => {
      expect(codeViewport?.scrollTop).toBe(727);
    });
    expect(scrollViewport.scrollTop).toBe(100);
    expect(
      pierreFile.shadowRoot?.querySelector<HTMLElement>("[data-code]")
        ?.scrollLeft,
    ).toBe(240);
    expect(
      pierreFile.shadowRoot
        ?.querySelector('[data-line="2"]')
        ?.hasAttribute("data-bb-source-code-target-line"),
    ).toBe(true);
  });

  it("reapplies the target line marker after a tail-only edit remounts a capped preview", async () => {
    const prefixLines = Array.from(
      { length: SOURCE_CODE_MAX_LINES },
      (_, index) => `line ${index + 1}`,
    );
    const firstContents = [...prefixLines, "tail version 1"].join("\n");
    const secondContents = [...prefixLines, "tail version 2"].join("\n");

    const view = render(
      <FilePreview
        headerMode="none"
        path="src/generated.ts"
        state={{
          kind: "ready",
          file: { name: "generated.ts", contents: firstContents },
          lineRange: { startLineNumber: 2, endLineNumber: 2 },
          textPreviewKind: null,
        }}
      />,
    );

    const firstMount = await screen.findByTestId("pierre-file");
    const firstInstanceId = firstMount.dataset.instanceId;
    await waitFor(() => {
      expect(
        firstMount.shadowRoot
          ?.querySelector('[data-line="2"]')
          ?.hasAttribute("data-bb-source-code-target-line"),
      ).toBe(true);
    });

    view.rerender(
      <FilePreview
        headerMode="none"
        path="src/generated.ts"
        state={{
          kind: "ready",
          file: { name: "generated.ts", contents: secondContents },
          lineRange: { startLineNumber: 2, endLineNumber: 2 },
          textPreviewKind: null,
        }}
      />,
    );

    await waitFor(() => {
      const remounted = screen.getByTestId("pierre-file");
      expect(remounted.dataset.instanceId).not.toBe(firstInstanceId);
      expect(
        remounted.shadowRoot
          ?.querySelector('[data-line="2"]')
          ?.hasAttribute("data-bb-source-code-target-line"),
      ).toBe(true);
    });
  });

  it("keeps a single code view mount when the highlighted file cache resolves", async () => {
    const cacheKey =
      "file-preview:/api/v1/projects/proj/files/content:thread-read-state.ts";

    renderWithWorkerPool(
      <FilePreview
        headerMode="none"
        path="apps/app/src/lib/thread-read-state.ts"
        state={{
          kind: "ready",
          file: {
            cacheKey,
            name: "thread-read-state.ts",
            contents: "export const marker = true;",
          },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );

    const pierreFile = await screen.findByTestId("pierre-file");
    const firstInstanceId = Number(pierreFile.dataset.instanceId);
    const renderCountBeforeHighlight = Number(pierreFile.dataset.renderCount);

    act(() => {
      pierreMock.state.cachedFileKeys.add(cacheKey);
      pierreMock.state.statsCallback?.(
        pierreMock.createStats({ fileCacheSize: 1 }),
      );
    });

    await waitFor(() => {
      expect(
        Number(screen.getByTestId("pierre-file").dataset.renderCount),
      ).toBeGreaterThan(renderCountBeforeHighlight);
    });
    expect(Number(screen.getByTestId("pierre-file").dataset.instanceId)).toBe(
      firstInstanceId,
    );
  });

  it("caps oversized code previews to a leading prefix until the full file is requested", async () => {
    const totalLineCount = SOURCE_CODE_MAX_LINES + 1_500;
    const contents = Array.from(
      { length: totalLineCount },
      (_, index) => `line ${index + 1}`,
    ).join("\n");

    render(
      <FilePreview
        headerMode="none"
        path="src/generated.ts"
        state={{
          kind: "ready",
          file: {
            cacheKey: "file-preview:generated",
            name: "generated.ts",
            contents,
          },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );

    await screen.findByTestId("pierre-file");
    expect(pierreMock.state.lastFile?.contents.split("\n")).toHaveLength(
      SOURCE_CODE_MAX_LINES,
    );
    expect(pierreMock.state.lastFile?.cacheKey).toBe(
      "file-preview:generated:head",
    );
    expect(
      screen.getByText(
        `Showing the first ${SOURCE_CODE_MAX_LINES.toLocaleString()} of ${totalLineCount.toLocaleString()} lines.`,
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Load full file" }));

    await waitFor(() => {
      expect(pierreMock.state.lastFile?.contents).toBe(contents);
    });
    expect(pierreMock.state.lastFile?.cacheKey).toBe("file-preview:generated");
    expect(screen.queryByRole("button", { name: "Load full file" })).toBeNull();
  });

  it("caps code previews by size even when they have few lines", async () => {
    const longLine = "x".repeat(200_000);
    const contents = [longLine, longLine, longLine, "tail"].join("\n");

    render(
      <FilePreview
        headerMode="none"
        path="assets/blob.txt"
        state={{
          kind: "ready",
          file: { name: "blob.txt", contents },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );

    expect(
      await screen.findByRole("button", { name: "Load full file" }),
    ).toBeTruthy();
    await screen.findByTestId("pierre-file");
    expect(pierreMock.state.lastFile?.contents).toBe(
      [longLine, longLine].join("\n"),
    );
  });

  it("shows the whole file when a line link points past the capped prefix", async () => {
    const totalLineCount = SOURCE_CODE_MAX_LINES + 20;
    const contents = Array.from(
      { length: totalLineCount },
      (_, index) => `line ${index + 1}`,
    ).join("\n");

    render(
      <FilePreview
        headerMode="none"
        path="src/generated.ts"
        state={{
          kind: "ready",
          file: { name: "generated.ts", contents },
          lineRange: {
            startLineNumber: SOURCE_CODE_MAX_LINES + 10,
            endLineNumber: SOURCE_CODE_MAX_LINES + 10,
          },
          textPreviewKind: null,
        }}
      />,
    );

    await screen.findByTestId("pierre-file");
    expect(pierreMock.state.lastFile?.contents).toBe(contents);
    expect(screen.queryByRole("button", { name: "Load full file" })).toBeNull();
  });

  it("draws a supplied Preview body under BB's header and keeps Raw as BB's code view", async () => {
    const renderPreview = vi.fn(({ content, url }) => (
      <div data-testid="plugin-preview" data-url={url}>
        {content}
      </div>
    ));
    render(
      <FilePreviewRenderPreviewContext.Provider value={renderPreview}>
        <FilePreview
          path="reports/page.html"
          download={{
            url: "/api/v1/threads/thr_1/thread-storage/files/reports/page.html",
            fileName: "page.html",
          }}
          state={{
            kind: "html",
            file: { name: "page.html", contents: "<h1>Page</h1>" },
            iframe: {
              sandbox: "allow-scripts",
              title: "reports/page.html",
              url: "/api/v1/threads/thr_1/thread-storage/files/reports/page.html",
            },
            lineRange: null,
          }}
        />
      </FilePreviewRenderPreviewContext.Provider>,
    );

    const body = screen.getByTestId("plugin-preview");
    expect(body.textContent).toBe("<h1>Page</h1>");
    expect(body.getAttribute("data-url")).toBe(
      `${window.location.origin}/api/v1/threads/thr_1/thread-storage/files/reports/page.html`,
    );
    expect(document.querySelector("iframe")).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(screen.queryByText("Loading preview…")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    expect(screen.queryByTestId("plugin-preview")).toBeNull();
    await screen.findByTestId("pierre-file");
    expect(pierreMock.state.lastFile?.contents).toBe("<h1>Page</h1>");
  });

  it("opens a rendered HTML preview in the external browser", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    render(
      <FilePreview
        path="docs/progress-vis.html"
        state={{
          kind: "html",
          file: { name: "progress-vis.html", contents: "<p>chart</p>" },
          iframe: {
            sandbox: "allow-scripts",
            title: "docs/progress-vis.html",
            url: "/api/v1/threads/thread-1/thread-storage/files/docs/progress-vis.html",
          },
          lineRange: null,
        }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Open in external browser" }),
    );

    expect(openSpy).toHaveBeenCalledWith(
      `${window.location.origin}/api/v1/threads/thread-1/thread-storage/files/docs/progress-vis.html`,
      "_blank",
      "noopener,noreferrer",
    );
    openSpy.mockRestore();
  });

  it("keeps compact file actions available without crowding the preview controls", async () => {
    const onRefresh = vi.fn();
    const onOpenInEditor = vi.fn();
    const view = render(
      <CompactViewportOverrideProvider isCompactViewport>
        <FilePreview
          path="reports/gallery.html"
          onRefresh={onRefresh}
          onOpenInEditor={onOpenInEditor}
          state={{
            kind: "html",
            file: { name: "gallery.html", contents: "<h1>Gallery</h1>" },
            iframe: {
              sandbox: "allow-scripts",
              title: "Gallery",
              url: "/gallery.html",
            },
            lineRange: null,
          }}
        />
      </CompactViewportOverrideProvider>,
    );
    expect(screen.getByRole("button", { name: "Preview" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Raw" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Copy HTML source" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh file" })).toBeNull();
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(
      screen.getByRole("button", { name: "Open in external browser" }),
    );
    expect(openSpy).toHaveBeenCalledWith(
      `${window.location.origin}/gallery.html`,
      "_blank",
      "noopener,noreferrer",
    );
    openSpy.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "File actions" }));
    const refresh = await screen.findByRole("menuitem", {
      name: "Refresh file",
    });
    expect(
      screen.getByRole("menuitem", { name: "Copy HTML source" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Copy file path" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Open in external browser" }),
    ).toBeNull();
    expect(view.container.closest('[inert], [aria-hidden="true"]')).toBeNull();
    fireEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "File actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open in editor" }),
    );
    expect(onOpenInEditor).toHaveBeenCalledWith("reports/gallery.html");
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    fireEvent.click(screen.getByRole("button", { name: "File actions" }));
    const wrap = await screen.findByRole("menuitemcheckbox", {
      name: "Wrap lines",
    });
    expect(wrap.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(wrap);
    fireEvent.click(screen.getByRole("button", { name: "File actions" }));
    expect(
      (
        await screen.findByRole("menuitemcheckbox", {
          name: "Wrap lines",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("enlarges the HTML file actions for narrow coarse pointers", () => {
    render(
      <FilePreview
        path="docs/progress-vis.html"
        onOpenInEditor={vi.fn()}
        state={{
          kind: "html",
          file: { name: "progress-vis.html", contents: "<p>chart</p>" },
          iframe: {
            sandbox: "allow-scripts",
            title: "docs/progress-vis.html",
            url: "/api/v1/threads/thread-1/thread-storage/files/docs/progress-vis.html",
          },
          lineRange: null,
        }}
      />,
    );

    const actionButtons = [
      screen.getByRole("button", { name: "Copy HTML source" }),
      screen.getByRole("button", { name: /Open in editor/ }),
    ];

    for (const actionButton of actionButtons) {
      expect(actionButton.classList.contains("max-md:pointer-coarse:h-9")).toBe(
        true,
      );
      expect(actionButton.classList.contains("max-md:pointer-coarse:w-9")).toBe(
        true,
      );
      expect(
        actionButton.classList.contains(
          "max-md:pointer-coarse:[&_[data-icon-root]]:size-5",
        ),
      ).toBe(true);
    }
  });

  it("hands the desktop shell an absolute preview url", () => {
    const openExternalUrl = vi.fn();
    (window as unknown as { bbDesktop: unknown }).bbDesktop = {
      openExternalUrl,
    };

    try {
      render(
        <FilePreview
          path="docs/progress-vis.html"
          state={{
            kind: "html",
            file: { name: "progress-vis.html", contents: "<h1>Progress</h1>" },
            iframe: {
              sandbox: "allow-scripts",
              title: "docs/progress-vis.html",
              url: "/api/v1/threads/thread-1/thread-storage/files/docs/progress-vis.html",
            },
            lineRange: null,
          }}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open in external browser" }),
      );

      expect(openExternalUrl).toHaveBeenCalledWith(
        `${window.location.origin}/api/v1/threads/thread-1/thread-storage/files/docs/progress-vis.html`,
      );
    } finally {
      delete (window as unknown as { bbDesktop?: unknown }).bbDesktop;
    }
  });

  it("offers no external browser action for a preview with no rendered page", () => {
    render(
      <FilePreview
        path="README.md"
        state={{
          kind: "ready",
          file: { name: "README.md", contents: "# Preview" },
          lineRange: null,
          textPreviewKind: "markdown",
        }}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Open in external browser" }),
    ).toBeNull();
  });

  it("toggles source line wrap from the header button", async () => {
    render(
      <FilePreview
        path="apps/app/src/lib/thread-read-state.ts"
        state={{
          kind: "ready",
          file: {
            name: "thread-read-state.ts",
            contents: "export const marker = true;",
          },
          lineRange: null,
          textPreviewKind: null,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Wrap lines" }));
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Wrap lines" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
    });

    fireEvent.click(screen.getByRole("button", { name: "Wrap lines" }));
    expect(
      screen
        .getByRole("button", { name: "Wrap lines" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("opens line-linked HTML files in rendered preview mode", () => {
    const { container } = render(
      <FilePreview
        path="docs/report.html"
        state={{
          kind: "html",
          file: {
            name: "report.html",
            contents: "<!doctype html><h1>Report</h1>",
          },
          iframe: {
            sandbox: "allow-scripts",
            title: "docs/report.html",
            url: "/preview/docs/report.html",
          },
          lineRange: { startLineNumber: 1023, endLineNumber: 1023 },
        }}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: "Preview" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    const iframe = container.querySelector("iframe");
    expect(iframe?.getAttribute("src")).toBe("/preview/docs/report.html");
    expect(iframe?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it("renders CSV previews as a table by default", () => {
    mockCsvTableLayout();
    render(
      <FilePreview
        path="reports/customers.csv"
        state={{
          kind: "ready",
          file: {
            name: "customers.csv",
            contents:
              'Name,Note\n"Ada, Lovelace","said ""hello"""\nGrace,"line two"',
          },
          lineRange: null,
          textPreviewKind: "csv",
        }}
      />,
    );

    expect(
      screen.getByRole("table", { name: "customers.csv CSV preview" }),
    ).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "Name" })).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "Note" })).not.toBeNull();
    expect(screen.getByRole("cell", { name: "Ada, Lovelace" })).not.toBeNull();
    expect(screen.getByRole("cell", { name: 'said "hello"' })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Copy CSV" })).not.toBeNull();
    expect(screen.queryByTestId("pierre-file")).toBeNull();
  });

  it("toggles CSV previews back to raw source", async () => {
    render(
      <FilePreview
        path="reports/customers.csv"
        state={{
          kind: "ready",
          file: {
            name: "customers.csv",
            contents: "Name,Score\nAda,10\n",
          },
          lineRange: null,
          textPreviewKind: "csv",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Raw" }));

    await screen.findByTestId("pierre-file");
    expect(
      screen.queryByRole("table", { name: "customers.csv CSV preview" }),
    ).toBeNull();
  });

  it("does not report truncation for a CSV exactly at the row cap", () => {
    const lines = ["name"];
    for (let rowIndex = 0; rowIndex < 500; rowIndex += 1) {
      lines.push(`r${rowIndex + 1}`);
    }

    const preview = buildCsvPreviewData(`${lines.join("\n")}\n`);

    expect(preview.rows.length).toBe(501);
    expect(preview.truncatedRows).toBe(false);
    expect(getCsvTruncationNote(preview, preview.rows.length - 1)).toBeNull();
  });

  it("mounts only the CSV rows near the viewport, not the whole 500x100 window", () => {
    vi.useFakeTimers();
    mockCsvTableLayout();
    const columnCount = 120;
    const header = Array.from({ length: columnCount }, (_, i) => `col_${i}`);
    const lines = [header.join(",")];
    for (let rowIndex = 0; rowIndex < 600; rowIndex += 1) {
      lines.push(header.map((_, c) => `r${rowIndex}c${c}`).join(","));
    }

    render(
      <FilePreview
        path="data/big.csv"
        state={{
          kind: "ready",
          file: { name: "big.csv", contents: lines.join("\n") },
          lineRange: null,
          textPreviewKind: "csv",
        }}
      />,
    );

    const table = screen.getByRole("table", { name: "big.csv CSV preview" });
    expect(screen.getByText("r0c0")).not.toBeNull();
    expect(table.querySelectorAll("td").length).toBeLessThan(6_000);
    const mountedRows = table.querySelectorAll("tbody tr[data-index]");
    expect(mountedRows.length).toBeGreaterThanOrEqual(14);
    expect(mountedRows.length).toBeLessThan(60);
    expect(screen.queryByText("r499c0")).toBeNull();

    const scrollBox = table.parentElement;
    if (!(scrollBox instanceof HTMLElement)) throw new Error("no scroll box");
    scrollBox.scrollTop = 499 * CSV_TEST_ROW_HEIGHT_PX;
    fireEvent.scroll(scrollBox);
    act(() => {
      vi.runOnlyPendingTimers();
    });
    expect(screen.getByText("r499c0")).not.toBeNull();
    expect(screen.queryByText("r0c0")).toBeNull();
    expect(table.querySelectorAll("tbody tr[data-index]").length).toBeLessThan(
      60,
    );
    expect(
      screen.getByText("Showing the first 500 rows and 100 columns."),
    ).not.toBeNull();
  });

  it("uses the CSV table preview for loaded CSV text files", () => {
    mockCsvTableLayout();
    render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="exports/scores.csv"
        filePreview={{
          kind: "text",
          content: "Name,Score\nAda,10\n",
          mimeType: "application/octet-stream",
          name: "scores.csv",
          path: "exports/scores.csv",
          url: "/api/v1/preview/scores",
        }}
        isLoading={false}
      />,
    );

    expect(
      screen.getByRole("table", { name: "scores.csv CSV preview" }),
    ).not.toBeNull();
    expect(screen.getByRole("cell", { name: "Ada" })).not.toBeNull();
    expect(screen.getByRole("cell", { name: "10" })).not.toBeNull();
  });

  it("states the reason a file preview failed", () => {
    render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="docs/huge.bin"
        error={
          new HttpError({
            status: 413,
            message: "File is too large to preview",
            code: "file_too_large",
            body: {
              code: "file_too_large",
              message: "File is too large to preview",
            },
          })
        }
        filePreview={undefined}
        isLoading={false}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe(
      "File is too large to preview",
    );
  });

  it("states the reason an SDK-sourced file preview failed", () => {
    render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="docs/notes.md"
        error={
          new BbHttpError({
            status: 502,
            code: "host_unavailable",
            message: "Host is not connected",
            body: {
              code: "host_unavailable",
              message: "Host is not connected",
            },
          })
        }
        filePreview={undefined}
        isLoading={false}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe("Host is not connected");
  });

  it.each([false, true])(
    "shows a confirmed missing file even with cached content (%s)",
    (cached) => {
      render(
        <SecondaryPanelFilePreview
          contentUpdatedAt={0}
          activePath="does-not-exist.md"
          error={new HttpError({ status: 404, message: "Not found" })}
          filePreview={
            cached
              ? {
                  kind: "text",
                  path: "does-not-exist.md",
                  content: "Previously loaded content",
                  mimeType: "text/markdown",
                  url: "/preview/does-not-exist.md",
                }
              : undefined
          }
          isLoading={false}
        />,
      );

      expect(screen.getByRole("alert").textContent).toBe("File not found.");
    },
  );

  it("keeps the dedicated not-found message for a 404 from the SDK", () => {
    render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="does-not-exist.md"
        error={
          new BbHttpError({
            status: 404,
            code: "ENOENT",
            message: "Path does not exist: /workspace/does-not-exist.md",
            body: {
              code: "ENOENT",
              message: "Path does not exist: /workspace/does-not-exist.md",
            },
          })
        }
        filePreview={undefined}
        isLoading={false}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe("File not found.");
  });

  it("falls back to the generic failure message when the error carries none", () => {
    render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="does-not-exist.md"
        error={new Error("   ")}
        filePreview={undefined}
        isLoading={false}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe("Failed to load file");
  });

  it("renders .htm files with the existing Preview and Raw controls", async () => {
    const path = "reports/report.HTM";
    const url = "/preview/reports/report.HTM";
    const view = render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={path}
        filePreview={{
          kind: "text",
          content: "<!doctype html><h1>Report</h1>",
          mimeType: "text/html",
          path,
          url,
        }}
        htmlPreviewUrl={url}
        isLoading={false}
      />,
    );

    expect(view.container.querySelector("iframe")?.getAttribute("src")).toBe(
      url,
    );
    expect(
      screen
        .getByRole("button", { name: "Preview" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    expect(
      screen.getByRole("button", { name: "Raw" }).getAttribute("aria-pressed"),
    ).toBe("true");
    await settleLazyModules();
    expect(
      view.container.querySelector("diffs-container")?.shadowRoot?.textContent,
    ).toBe("<!doctype html><h1>Report</h1>");
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(view.container.querySelector("iframe")?.getAttribute("src")).toBe(
      url,
    );
  });

  it("renders HTML over the preview render limit as source instead of an iframe", () => {
    const content = `<html>${"a".repeat(5 * 1024 * 1024)}</html>`;
    const view = render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="reports/large.html"
        filePreview={{
          kind: "text",
          content,
          mimeType: "text/html",
          path: "reports/large.html",
          url: "/api/v1/threads/thread-1/thread-storage/files/reports/large.html",
        }}
        htmlPreviewUrl="/api/v1/threads/thread-1/thread-storage/files/reports/large.html"
        isLoading={false}
      />,
    );

    expect(view.container.querySelector("iframe")).toBeNull();
  });

  it("offers Download instead of rendering HTML too large to preview", () => {
    const view = render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="reports/huge.html"
        filePreview={{
          kind: "unsupported",
          mimeType: "text/html",
          path: "reports/huge.html",
          reason: "too-large",
          sizeBytes: 30 * 1024 * 1024,
          url: "/api/v1/threads/thread-1/thread-storage/files/reports/huge.html",
        }}
        htmlPreviewUrl="/api/v1/threads/thread-1/thread-storage/files/reports/huge.html"
        isLoading={false}
      />,
    );

    expect(view.container.querySelector("iframe")).toBeNull();
    expect(
      screen.getByText("This file is too large to preview."),
    ).not.toBeNull();
    expect(
      screen.getByRole("link", { name: "Download" }).getAttribute("href"),
    ).toBe("/api/v1/threads/thread-1/thread-storage/files/reports/huge.html");
  });

  it.each([
    {
      name: "README.md",
      kind: "text",
      content: "# Original\r\n",
      mimeType: "text/markdown",
    },
    {
      name: "package.json",
      kind: "text",
      content: '{"name":"original"}',
      mimeType: "application/json",
    },
    {
      name: "report.html",
      kind: "text",
      content: "<h1>Original</h1>",
      mimeType: "text/html",
    },
    {
      name: "data.csv",
      kind: "text",
      content: "name,value\nAda,1",
      mimeType: "text/csv",
    },
    { name: "empty.txt", kind: "text", content: "", mimeType: "text/plain" },
    { name: "image.png", kind: "image", mimeType: "image/png" },
    { name: "video.mp4", kind: "video", mimeType: "video/mp4" },
  ] as const)(
    "downloads original $name from both header layouts",
    async (file) => {
      const path = `reports/${file.name}`;
      const url = `/api/v1/threads/thread-1/worktree/files/${path}?ref=HEAD`;
      const downloads: Array<{ href: string | null; name: string }> = [];
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(function (this: HTMLAnchorElement) {
          downloads.push({
            href: this.getAttribute("href"),
            name: this.download,
          });
        });
      try {
        for (const compact of [false, true]) {
          const view = render(
            <CompactViewportOverrideProvider isCompactViewport={compact}>
              <SecondaryPanelFilePreview
                contentUpdatedAt={0}
                activePath={path}
                filePreview={{ ...file, path, url }}
                htmlPreviewUrl={file.name.endsWith(".html") ? url : null}
                isLoading={false}
              />
            </CompactViewportOverrideProvider>,
          );
          if (compact) {
            fireEvent.click(
              screen.getByRole("button", { name: "File actions" }),
            );
            fireEvent.click(
              await screen.findByRole("menuitem", { name: "Download" }),
            );
          } else {
            fireEvent.click(screen.getByRole("button", { name: "Download" }));
          }
          expect(downloads.at(-1)).toEqual({ href: url, name: file.name });
          view.unmount();
        }
        expect(downloads).toHaveLength(2);
      } finally {
        click.mockRestore();
      }
    },
  );

  it("hides Download when the loaded file no longer matches the active preview", () => {
    const preview = (activePath: string, error?: Error) => (
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={activePath}
        error={error}
        filePreview={{
          kind: "text",
          content: "old",
          path: "old.txt",
          mimeType: "text/plain",
          url: "/files/old.txt",
        }}
        isLoading={false}
      />
    );
    const view = render(preview("old.txt"));
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    view.rerender(preview("new.txt"));
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    view.rerender(
      preview("old.txt", new HttpError({ status: 404, message: "Not found" })),
    );
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("links Download to the file's raw URL under its basename", () => {
    render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath="qa/report-with-images.zip"
        filePreview={{
          kind: "unsupported",
          mimeType: "application/zip",
          path: "qa/report-with-images.zip",
          reason: "binary",
          sizeBytes: 2048,
          url: "/api/v1/projects/p1/files/raw?path=qa%2Freport-with-images.zip",
        }}
        isLoading={false}
      />,
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("application/zip · 2.0 KB")).not.toBeNull();
    expect(
      screen.getByText("This file type can't be previewed."),
    ).not.toBeNull();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download.getAttribute("href")).toBe(
      "/api/v1/projects/p1/files/raw?path=qa%2Freport-with-images.zip",
    );
    expect(download.getAttribute("download")).toBe("report-with-images.zip");
  });

  it("passes cache keys for loaded text previews to Pierre", async () => {
    const firstPreview = {
      kind: "text" as const,
      content: "export const first = true;",
      mimeType: "application/typescript",
      path: "apps/app/src/lib/thread-read-state.ts",
      url: "/api/v1/preview/one",
    };
    const view = render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={firstPreview.path}
        filePreview={firstPreview}
        isLoading={false}
      />,
    );

    await waitFor(() =>
      expect(pierreMock.state.lastFile?.cacheKey).toBeTruthy(),
    );
    const firstCacheKey = pierreMock.state.lastFile?.cacheKey;

    view.rerender(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={firstPreview.path}
        filePreview={{
          ...firstPreview,
          content: "export const second = true;",
        }}
        isLoading={false}
      />,
    );

    await waitFor(() => {
      expect(pierreMock.state.lastFile?.cacheKey).toBeTruthy();
      expect(pierreMock.state.lastFile?.cacheKey).not.toBe(firstCacheKey);
    });
  });

  it("keeps the file icon still while the body skeleton covers a first load", () => {
    vi.useFakeTimers();
    render(<FilePreview path="open-prs.md" state={{ kind: "loading" }} />);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByText("Loading preview…")).toBeNull();
  });

  it("tracks preview loading across view changes, document revisions, and URLs", () => {
    vi.useFakeTimers();
    const preview = (revision: string, url = "/gallery.html") => (
      <FilePreview
        path="gallery.html"
        state={{
          kind: "html",
          file: {
            name: "gallery.html",
            contents: "<h1>Gallery</h1>",
            cacheKey: revision,
          },
          iframe: { sandbox: "allow-scripts", title: "Gallery", url },
          lineRange: null,
        }}
      />
    );
    const view = render(
      <FilePreview
        path="gallery.html"
        state={{ kind: "loading" }}
        isRefreshing
        onRefresh={() => {}}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const loadingStatus = screen.getByRole("status");
    expect(loadingStatus.textContent).toBe("Loading preview…");
    view.rerender(preview("first"));
    expect(screen.getByRole("status")).toBe(loadingStatus);
    const frame = screen.getByTitle("Gallery");
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.load(frame);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTitle("Gallery")).toBe(frame);

    view.rerender(preview("second"));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.load(screen.getByTitle("Gallery"));
    expect(screen.queryByRole("status")).toBeNull();

    view.rerender(preview("second", "/gallery.html?retry=1"));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.load(screen.getByTitle("Gallery"));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reloads an HTML iframe only when the fetched source changes", () => {
    const path = "reports/preview.html";
    const htmlPreviewUrl =
      "/api/v1/threads/thread-1/worktree/files/preview.html";
    const firstPreview = {
      kind: "text" as const,
      content: "<!doctype html><h1>First</h1>",
      mimeType: "text/html",
      path,
      url: htmlPreviewUrl,
    };
    const view = render(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={path}
        filePreview={firstPreview}
        htmlPreviewUrl={htmlPreviewUrl}
        isLoading={false}
      />,
    );

    const firstIframe = screen.getByTitle(path);

    view.rerender(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={path}
        filePreview={{ ...firstPreview }}
        htmlPreviewUrl={htmlPreviewUrl}
        isLoading={false}
      />,
    );
    expect(screen.getByTitle(path)).toBe(firstIframe);

    view.rerender(
      <SecondaryPanelFilePreview
        contentUpdatedAt={0}
        activePath={path}
        filePreview={{
          ...firstPreview,
          content: "<!doctype html><h1>Updated</h1>",
        }}
        htmlPreviewUrl={htmlPreviewUrl}
        isLoading={false}
      />,
    );
    expect(screen.getByTitle(path)).not.toBe(firstIframe);
  });
});
