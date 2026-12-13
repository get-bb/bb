// @vitest-environment jsdom

import { ApplicationUrlDialog } from "@/components/ApplicationUrlDialog";
import { resolveApplicationUrlConfirmation } from "@/lib/application-url";
import { LazyMarkdownHtml } from "./lazy-markdown-html";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import {
  LOCAL_FILE_TEST_HOST_ID,
  createMarkdownLocalFileHostTestWrapper,
} from "@/test/fixtures/markdown-local-file-host";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { highlightMarkdownCode } from "./markdown-code-highlight";
import { MarkdownPreview } from "./markdown-preview";
import { WIDE_BLOCK_START_OFFSET_VARIABLE } from "./wide-block";
import {
  MarkdownLocalFileContextMenuContext,
  type MarkdownLinkRouting,
} from "./markdown-link-routing";

const workspaceLinkRouting = {
  localFile: {
    absoluteLinks: {
      kind: "trusted-host",
    },
    hostId: null,
    relativeLinks: {
      baseDir: "/workspace",
      rootPath: "/workspace",
    },
    onOpenLink: vi.fn(() => true),
  },
} satisfies MarkdownLinkRouting;

const inlineCodeLinkRouting = {
  localFile: {
    ...workspaceLinkRouting.localFile,
    hostId: LOCAL_FILE_TEST_HOST_ID,
  },
} satisfies MarkdownLinkRouting;

await LazyMarkdownHtml.preload();

afterEach(() => {
  resolveApplicationUrlConfirmation("cancel");
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function mockResizeObserverDeliveries(): {
  notifyResize: () => void;
  observerCount: () => number;
  observed: Element[];
} {
  const observed: Element[] = [];
  const observers: Array<{
    callback: ResizeObserverCallback;
    instance: ResizeObserver;
    targets: Set<Element>;
  }> = [];

  class ResizeObserverMock {
    private readonly record: (typeof observers)[number];
    constructor(callback: ResizeObserverCallback) {
      this.record = {
        callback,
        instance: this as unknown as ResizeObserver,
        targets: new Set(),
      };
      observers.push(this.record);
    }
    observe(target: Element): void {
      observed.push(target);
      this.record.targets.add(target);
    }
    unobserve(target: Element): void {
      this.record.targets.delete(target);
    }
    disconnect(): void {
      this.record.targets.clear();
    }
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  return {
    observed,
    observerCount: () => observers.length,
    notifyResize: () => {
      act(() => {
        for (const { callback, instance, targets } of observers) {
          if (targets.size === 0) continue;
          callback(
            Array.from(
              targets,
              (target) => ({ target }) as unknown as ResizeObserverEntry,
            ),
            instance,
          );
        }
      });
    },
  };
}

function requireElement(container: ParentNode, selector: string): Element {
  const element = container.querySelector(selector);
  if (element === null) {
    throw new Error(`Expected an element matching ${selector}`);
  }
  return element;
}

describe("MarkdownPreview", () => {
  it("shares one observer and observes content width only for table previews", () => {
    const { notifyResize, observed, observerCount } =
      mockResizeObserverDeliveries();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      bottom: 100,
      height: 100,
      left: 0,
      right: 320,
      top: 0,
      width: 320,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const plain = render(<MarkdownPreview content="Plain paragraph" />);
    expect(observed).toHaveLength(0);
    plain.unmount();

    const { container } = render(
      <>
        <MarkdownPreview content={"| A |\n| - |\n| B |"} />
        <MarkdownPreview content={"| C |\n| - |\n| D |"} />
      </>,
    );
    const breakouts = Array.from(
      container.querySelectorAll("table"),
      (table) => table.parentElement?.parentElement,
    );

    expect(observerCount()).toBe(1);
    expect(observed).toHaveLength(2);
    expect(
      observed.every((element) =>
        element.hasAttribute("data-markdown-preview"),
      ),
    ).toBe(true);
    expect(
      breakouts.every(
        (breakout) => breakout?.style.getPropertyValue("--md-content-w") !== "",
      ),
    ).toBe(true);
    notifyResize();
    expect(
      breakouts.every(
        (breakout) =>
          breakout?.style.getPropertyValue("--md-content-w") === "320px",
      ),
    ).toBe(true);
  });

  it("keeps tables in the column when wide blocks are contained", () => {
    const table = "| A |\n| - |\n| B |";
    const { container } = render(
      <>
        <div data-testid="breakout">
          <MarkdownPreview content={table} />
        </div>
        <div data-testid="contained">
          <MarkdownPreview content={table} wideBlockLayout="contained" />
        </div>
      </>,
    );

    const breakout = screen
      .getByTestId("breakout")
      .querySelector("[data-wide-block]");
    expect(breakout?.getAttribute("data-wide-block")).toBe("content");
    expect(breakout?.className).toContain("my-2");
    expect(
      screen.getByTestId("contained").querySelector("[data-wide-block]"),
    ).toBeNull();
    expect(
      screen.getByTestId("contained").querySelector("table")?.parentElement
        ?.className,
    ).toBe("max-w-full overflow-x-auto my-2");
    expect(container.querySelectorAll("table")).toHaveLength(2);
  });

  it("caps the table breakout at the nearest horizontally clipped ancestor", () => {
    const { notifyResize } = mockResizeObserverDeliveries();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const left = Number(this.dataset.left ?? 100);
        const width = Number(this.dataset.width ?? 300);
        return {
          bottom: 10,
          height: 10,
          left,
          right: left + width,
          top: 0,
          width,
          x: left,
          y: 0,
          toJSON: () => ({}),
        };
      },
    );
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
      function (this: Element) {
        return Number((this as HTMLElement).dataset.width ?? 300);
      },
    );

    const renderClipped = (clipWidth: number) =>
      render(
        <div
          data-left="0"
          data-width={String(clipWidth)}
          style={{ overflowX: "hidden" }}
        >
          <MarkdownPreview content={"| A |\n| - |\n| B |"} />
        </div>,
      );

    const flush = renderClipped(400);
    const flushBlock =
      flush.container.querySelector("table")?.parentElement?.parentElement;
    notifyResize();
    expect(flushBlock?.style.getPropertyValue("--md-wide-block-max")).toBe(
      "calc(300px - 2rem)",
    );
    flush.unmount();

    const roomy = renderClipped(600);
    const roomyBlock =
      roomy.container.querySelector("table")?.parentElement?.parentElement;
    notifyResize();
    expect(roomyBlock?.style.getPropertyValue("--md-wide-block-max")).toBe(
      "calc(500px - 2rem)",
    );
    roomy.unmount();

    const sheet = document.createElement("style");
    sheet.textContent = ".overflow-x-hidden { overflow-x: hidden; }";
    document.head.appendChild(sheet);
    const rooted = render(
      <div data-left="0" data-width="600">
        <MarkdownPreview
          className="overflow-x-hidden"
          content={"| A |\n| - |\n| B |"}
        />
      </div>,
    );
    const rootedBlock =
      rooted.container.querySelector("table")?.parentElement?.parentElement;
    notifyResize();
    expect(rootedBlock?.style.getPropertyValue("--md-wide-block-max")).toBe(
      "calc(300px - 2rem)",
    );
    sheet.remove();
    rooted.unmount();

    const startAlignedSheet = document.createElement("style");
    startAlignedSheet.textContent = `.start-aligned [data-markdown-preview] { ${WIDE_BLOCK_START_OFFSET_VARIABLE}: 0px; }`;
    document.head.appendChild(startAlignedSheet);
    const startAligned = render(
      <div
        className="start-aligned"
        data-left="0"
        data-width="1200"
        style={{ overflowX: "hidden" }}
      >
        <MarkdownPreview content={"| A |\n| - |\n| B |"} />
      </div>,
    );
    const startAlignedBlock =
      startAligned.container.querySelector("table")?.parentElement
        ?.parentElement;
    notifyResize();
    expect(
      startAlignedBlock?.style.getPropertyValue("--md-wide-block-max"),
    ).toBe("calc(1100px - 1rem)");
    startAlignedSheet.remove();
  });

  it("sizes a table from the last measured column before its first paint, so it never lays out wider and then rewraps", () => {
    mockResizeObserverDeliveries();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      bottom: 100,
      height: 100,
      left: 0,
      right: 342,
      top: 0,
      width: 342,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const { container } = render(
      <MarkdownPreview content={"| A |\n| - |\n| B |"} />,
    );
    const breakout = container.querySelector("table")?.parentElement
      ?.parentElement as HTMLElement;
    expect(breakout.style.getPropertyValue("--md-content-w")).not.toBe("");
  });

  it("starts a table from the geometry its own column last measured, never from another column's", () => {
    const { notifyResize } = mockResizeObserverDeliveries();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const width = this.isConnected
          ? Number(this.closest<HTMLElement>("[data-width]")?.dataset.width)
          : 0;
        return {
          bottom: 10,
          height: 10,
          left: 0,
          right: width,
          top: 0,
          width,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      },
    );
    const column = (width: number, content: string) => (
      <div data-timeline-row-list="top-level" data-width={String(width)}>
        <div data-message-column="assistant">
          <MarkdownPreview content={content} />
        </div>
      </div>
    );
    const view = render(
      <>
        {column(712, "| A |\n| - |\n| B |")}
        {column(265, "| C |\n| - |\n| D |")}
      </>,
    );
    const widths = Array.from(
      view.container.querySelectorAll("table"),
      (table) =>
        table.parentElement?.parentElement?.style.getPropertyValue(
          "--md-content-w",
        ),
    );
    expect(widths).toEqual(["712px", "265px"]);
    view.unmount();
    notifyResize();
  });

  it("forgets a column's table geometry when the column resizes, even with no table mounted", async () => {
    const { notifyResize } = mockResizeObserverDeliveries();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const width = this.isConnected
          ? Number(this.closest<HTMLElement>("[data-width]")?.dataset.width)
          : 0;
        return {
          bottom: 10,
          height: 10,
          left: 0,
          right: width,
          top: 0,
          width,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      },
    );
    const column = (width: number, content: string) => (
      <div data-timeline-row-list="top-level" data-width={String(width)}>
        <div data-message-column="assistant">
          <MarkdownPreview content={content} />
        </div>
      </div>
    );
    const view = render(column(712, "| A |\n| - |\n| B |"));
    notifyResize();
    view.rerender(column(712, "No table."));
    await act(async () => {});
    notifyResize();
    view.rerender(column(390, "No table."));
    notifyResize();
    view.rerender(column(390, "| C |\n| - |\n| D |"));
    expect(
      view.container
        .querySelector("table")
        ?.parentElement?.parentElement?.style.getPropertyValue(
          "--md-content-w",
        ),
    ).toBe("390px");
    view.unmount();
    notifyResize();
  });

  it("skips height-only resize events for tables", () => {
    const { notifyResize } = mockResizeObserverDeliveries();
    let width = 320;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({
        bottom: 0,
        height: 0,
        left: 0,
        right: width,
        top: 0,
        width,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    );

    const { container } = render(
      <MarkdownPreview content={"| A |\n| - |\n| B |"} />,
    );
    const breakout = container.querySelector("table")?.parentElement
      ?.parentElement as HTMLElement;
    expect(breakout.style.getPropertyValue("--md-content-w")).not.toBe("");
    notifyResize();
    expect(breakout.style.getPropertyValue("--md-content-w")).toBe("320px");

    breakout.style.setProperty("--md-content-w", "sentinel");
    notifyResize();
    expect(breakout.style.getPropertyValue("--md-content-w")).toBe("sentinel");

    width = 480;
    notifyResize();
    expect(breakout.style.getPropertyValue("--md-content-w")).toBe("480px");
  });

  it("keeps the starting number of an ordered list", () => {
    const { container } = render(
      <MarkdownPreview content={"> 2. What happens if debt is unpaid?"} />,
    );

    expect(container.querySelector("ol")?.getAttribute("start")).toBe("2");
  });

  it("preserves task markers only on checklist rows in a mixed list", () => {
    const { container } = render(
      <MarkdownPreview
        content={"- Release\n  - [x] Build\n  - [ ] Test\n- Notes"}
      />,
    );
    const tasks = container.querySelectorAll("li.task-list-item");
    expect(Array.from(tasks, (item) => item.textContent?.trim())).toEqual([
      "Build",
      "Test",
    ]);
    expect(
      container.querySelectorAll("li.task-list-item > input:checked"),
    ).toHaveLength(1);
  });

  it("keeps single-line fences without a language separate from inline code", () => {
    const content =
      "`pnpm` commands\n\n```\npnpm install\n```\n\n```\npnpm test\n```";
    const { container } = render(<MarkdownPreview content={content} />);
    const blocks = container.querySelectorAll("pre code");

    expect(requireElement(container, "p code").textContent).toBe("pnpm");
    expect(Array.from(blocks, (code) => code.textContent)).toEqual([
      "pnpm install",
      "pnpm test",
    ]);
    for (const name of ["Copy code", "Wrap lines"]) {
      expect(screen.getAllByRole("button", { name })).toHaveLength(2);
    }
  });

  it("HTML-escapes fenced code so it cannot inject markup", () => {
    const { container } = render(
      <MarkdownPreview
        content={'```ts\nconst html = "<script>alert(1)</script>";\n```'}
      />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });

  it("keeps highlighted code DOM until the code text changes", () => {
    const fence = "```ts\nconst a = 1;\n```";
    const view = render(<MarkdownPreview content={`${fence}\n\nPara one.`} />);
    const code = requireElement(view.container, "pre code");
    const line = requireElement(code, "span.sh__line");
    const observer = new MutationObserver(() => {});
    observer.observe(code, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    view.rerender(
      <MarkdownPreview content={`${fence}\n\nPara one.\n\nPara two.`} />,
    );

    const mutations = observer.takeRecords();
    observer.disconnect();
    expect(view.container.textContent).toContain("Para two.");
    expect(mutations).toHaveLength(0);
    expect(line.isConnected).toBe(true);

    view.rerender(
      <MarkdownPreview
        content={"```ts\nconst a = 1;\nconst b = 2;\n```\n\nPara one."}
      />,
    );

    const expected = document.createElement("code");
    expected.innerHTML = highlightMarkdownCode({
      code: "const a = 1;\nconst b = 2;",
      language: "ts",
    });
    expect(requireElement(view.container, "pre code")).toBe(code);
    expect(code.innerHTML).toBe(expected.innerHTML);
    expect(code.querySelectorAll("span.sh__line")).toHaveLength(2);
  });

  it.each([
    ["README.md", "/workspace/README.md", null],
    ["docs/guide.markdown:4", "/workspace/docs/guide.markdown", 4],
    ["src/app.ts", "/workspace/src/app.ts", null],
    ["src/app.ts:42", "/workspace/src/app.ts", 42],
    ["src/app.ts:42:3", "/workspace/src/app.ts", 42],
    ["package.json:12:3", "/workspace/package.json", 12],
    ["./scripts/run", "/workspace/scripts/run", null],
    ["scripts/run:7", "/workspace/scripts/run", 7],
    ["/workspace/scripts/run", "/workspace/scripts/run", null],
    ["./scripts/run:7:2", "/workspace/scripts/run", 7],
    ["Dockerfile:8", "/workspace/Dockerfile", 8],
    [".gitignore", "/workspace/.gitignore", null],
    ["/workspace/src/app.ts:9:2", "/workspace/src/app.ts", 9],
    ["C:\\repo\\src\\app.ts:12:3", "C:\\repo\\src\\app.ts", 12],
  ])(
    "opens inline-code file reference %s at its line",
    async (reference, path, line) => {
      const { wrapper } = createMarkdownLocalFileHostTestWrapper(() => true);
      render(
        <MarkdownPreview
          content={`Read \`${reference}\`.`}
          linkRouting={inlineCodeLinkRouting}
        />,
        { wrapper },
      );

      const link = await screen.findByRole("link", { name: reference });
      expect(link.getAttribute("href")).toBe(
        `${path.startsWith("C:") ? "file:///C:/repo/src/app.ts" : `file://${path}`}${line === null ? "" : `#L${line}`}`,
      );
      fireEvent.click(link);
      expect(
        workspaceLinkRouting.localFile.onOpenLink,
      ).toHaveBeenCalledExactlyOnceWith({
        path,
        lineRange:
          line === null ? null : { startLineNumber: line, endLineNumber: line },
        machine: null,
        openTargetId: null,
      });
    },
  );

  it.each([
    "origin/main",
    "...[origin/main]",
    "feature/my-branch",
    "scripts/run",
    "orange",
    "npm.test()",
    "cat src/app.ts",
    "https://example.com/app.ts:42",
    "src/app.ts:0",
    "src/app.ts:9007199254740992",
    "../outside.ts:4",
    "src/app.ts?raw",
  ])("keeps non-file inline code %s literal", (reference) => {
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      () => true,
    );
    render(
      <MarkdownPreview
        content={`Read \`${reference}\`.`}
        linkRouting={inlineCodeLinkRouting}
      />,
      { wrapper },
    );

    expect(screen.queryByRole("link", { name: reference })).toBeNull();
    expect(screen.getByText(reference).tagName).toBe("CODE");
    expect(pathsExist).not.toHaveBeenCalled();
  });

  it("links only inline-code file references that exist on the host, checked in one batch", async () => {
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      (path) => path === "/workspace/src/app.ts",
    );
    render(
      <MarkdownPreview
        content="Edit `src/app.ts:4`, `scheduler.py`, `thread.idle`, and `bb.app`."
        linkRouting={inlineCodeLinkRouting}
      />,
      { wrapper },
    );

    expect(
      (await screen.findByRole("link", { name: "src/app.ts:4" })).getAttribute(
        "href",
      ),
    ).toBe("file:///workspace/src/app.ts#L4");
    for (const reference of ["scheduler.py", "thread.idle", "bb.app"]) {
      expect(screen.queryByRole("link", { name: reference })).toBeNull();
      expect(screen.getByText(reference).tagName).toBe("CODE");
    }
    expect(pathsExist).toHaveBeenCalledOnce();
    expect([...pathsExist.mock.calls[0]![0].paths].sort()).toEqual([
      "/workspace/bb.app",
      "/workspace/scheduler.py",
      "/workspace/src/app.ts",
      "/workspace/thread.idle",
    ]);
  });

  it("links bare prose paths that exist on the host, in the same batch as inline code", async () => {
    const report = "/Users/me/.bb/thread-storage/thr_dcwivn5n8w/REPORT.md";
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      (path) => path === report || path === "/workspace/src/app.ts",
    );
    const { container } = render(
      <MarkdownPreview
        content={`Report: ${report}. Also /tmp/missing.md and \`/workspace/src/app.ts:4\`, see (/workspace/src/app.ts:7).`}
        linkRouting={inlineCodeLinkRouting}
      />,
      { wrapper },
    );

    const link = await screen.findByRole("link", { name: report });
    expect(link.getAttribute("href")).toBe(`file://${report}`);
    expect(
      screen
        .getByRole("link", { name: "/workspace/src/app.ts:7" })
        .getAttribute("href"),
    ).toBe("file:///workspace/src/app.ts#L7");
    expect(screen.queryByRole("link", { name: "/tmp/missing.md" })).toBeNull();
    expect(container.textContent).toBe(
      `Report: ${report}. Also /tmp/missing.md and /workspace/src/app.ts:4, see (/workspace/src/app.ts:7).`,
    );
    fireEvent.click(link);
    expect(inlineCodeLinkRouting.localFile.onOpenLink).toHaveBeenLastCalledWith(
      { path: report, lineRange: null, machine: null, openTargetId: null },
    );
    expect(pathsExist).toHaveBeenCalledOnce();
    expect([...pathsExist.mock.calls[0]![0].paths].sort()).toEqual([
      report,
      "/tmp/missing.md",
      "/workspace/src/app.ts",
    ]);
  });

  it("resolves ~/ paths against the host home directory", async () => {
    const directory = vi.spyOn(sdk.hosts, "directory").mockResolvedValue({
      directory: "/home/me",
      parent: "/home",
      entries: [],
      roots: ["/"],
    });
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      (path) => path.startsWith("/home/me/"),
    );
    render(
      <MarkdownPreview
        content="Notes in ~/notes/todo.md:3 and `~/.bb/bb.db`."
        linkRouting={inlineCodeLinkRouting}
      />,
      { wrapper },
    );

    expect(
      (
        await screen.findByRole("link", { name: "~/notes/todo.md:3" })
      ).getAttribute("href"),
    ).toBe("file:///home/me/notes/todo.md#L3");
    expect(
      (await screen.findByRole("link", { name: "~/.bb/bb.db" })).getAttribute(
        "href",
      ),
    ).toBe("file:///home/me/.bb/bb.db");
    expect(directory).toHaveBeenCalledOnce();
    expect(directory.mock.calls[0]![0]).toMatchObject({
      hostId: LOCAL_FILE_TEST_HOST_ID,
    });
    expect(
      [...pathsExist.mock.calls.flatMap(([{ paths }]) => paths)].sort(),
    ).toEqual(["/home/me/.bb/bb.db", "/home/me/notes/todo.md"]);
  });

  it("keeps bare paths as plain text without a host or file routing", () => {
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      () => true,
    );
    const content = "Report: /tmp/REPORT.md.";
    const { container, rerender } = render(
      <MarkdownPreview content={content} linkRouting={workspaceLinkRouting} />,
      { wrapper },
    );
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<MarkdownPreview content={content} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.textContent).toBe(content);
    expect(pathsExist).not.toHaveBeenCalled();
  });

  it("keeps bare paths outside a contained root as plain text", async () => {
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      () => true,
    );
    render(
      <MarkdownPreview
        content="See /workspace/a.md and /etc/hosts.txt."
        linkRouting={{
          localFile: {
            ...inlineCodeLinkRouting.localFile,
            absoluteLinks: { kind: "contained", rootPath: "/workspace" },
          },
        }}
      />,
      { wrapper },
    );
    await screen.findByRole("link", { name: "/workspace/a.md" });
    expect(screen.queryByRole("link", { name: "/etc/hosts.txt" })).toBeNull();
    expect(pathsExist.mock.calls.flatMap(([{ paths }]) => paths)).toEqual([
      "/workspace/a.md",
    ]);
  });

  it("links bare paths in raw-HTML messages", async () => {
    const { wrapper } = createMarkdownLocalFileHostTestWrapper(() => true);
    render(
      <MarkdownPreview
        allowHtml
        content={"<b>Done</b> see /tmp/REPORT.md"}
        linkRouting={inlineCodeLinkRouting}
      />,
      { wrapper },
    );
    expect(
      (
        await screen.findByRole("link", { name: "/tmp/REPORT.md" })
      ).getAttribute("href"),
    ).toBe("file:///tmp/REPORT.md");
  });

  describe("machine-prefixed file paths", () => {
    const MACHINE_HOSTS = [
      { id: "host_m4", name: "M4" },
      { id: "host_m5", name: "M5" },
      { id: "host_intel", name: "Intel" },
    ];
    const REPORT = "/Users/me/x/REPORT.md";
    const NOTES = "/Users/me/x/NOTES.md";

    function machineHostWrapper(files: Record<string, readonly string[]>) {
      vi.spyOn(sdk.hosts, "list").mockResolvedValue(
        MACHINE_HOSTS.map((host) =>
          makeHost({ ...host, createdAt: 1, updatedAt: 1 }),
        ),
      );
      const pathsExist = vi
        .spyOn(sdk.hosts, "pathsExist")
        .mockImplementation(async ({ hostId, paths }) => ({
          existence: Object.fromEntries(
            paths.map((path) => [path, files[hostId]?.includes(path) ?? false]),
          ),
        }));
      const { wrapper } = createQueryClientTestHarness();
      return { pathsExist, wrapper };
    }

    function checkedPaths(
      pathsExist: ReturnType<typeof machineHostWrapper>["pathsExist"],
    ): Record<string, string[]> {
      const checked: Record<string, string[]> = {};
      for (const [{ hostId, paths }] of pathsExist.mock.calls) {
        checked[hostId] = [...(checked[hostId] ?? []), ...paths].sort();
      }
      return checked;
    }

    it("links paths on known machines that exist there, in a thread without a host", async () => {
      const { pathsExist, wrapper } = machineHostWrapper({
        host_m4: [REPORT, NOTES],
        host_intel: ["/repo/a.ts"],
      });
      const content = `Report: M4:${REPORT}. Code \`intel:/repo/a.ts:3\`, [notes](M4:${NOTES}), missing M4:/tmp/missing.md, wrong machine Intel:${REPORT}, unknown M9:${REPORT}, \`M9:/repo/a.ts\` and [u](M9:${NOTES}).`;
      const { container } = render(
        <MarkdownPreview
          content={content}
          linkRouting={workspaceLinkRouting}
        />,
        { wrapper },
      );

      const report = await screen.findByRole("link", {
        name: `M4:${REPORT}`,
      });
      expect(report.getAttribute("href")).toBe(`M4:${REPORT}`);
      expect(
        (
          await screen.findByRole("link", { name: "intel:/repo/a.ts:3" })
        ).getAttribute("href"),
      ).toBe("intel:/repo/a.ts:3");
      await screen.findByRole("link", { name: "notes" });
      expect(screen.getAllByRole("link")).toHaveLength(3);
      expect(container.textContent).toBe(
        content
          .replaceAll("`", "")
          .replace(`[notes](M4:${NOTES})`, "notes")
          .replace(`[u](M9:${NOTES})`, "u"),
      );
      fireEvent.click(report);
      expect(
        workspaceLinkRouting.localFile.onOpenLink,
      ).toHaveBeenLastCalledWith({
        path: REPORT,
        lineRange: null,
        machine: "M4",
        openTargetId: null,
      });
      expect(checkedPaths(pathsExist)).toEqual({
        host_intel: [REPORT, "/repo/a.ts"],
        host_m4: [REPORT, "/tmp/missing.md"],
      });
    });

    it("keeps machine links through the sanitized HTML path", async () => {
      const { wrapper } = machineHostWrapper({ host_m4: [REPORT] });
      render(
        <MarkdownPreview
          allowHtml
          content={`<b>Done</b> [report](M4:${REPORT}) [u](M9:${REPORT}) and M4:${REPORT}`}
          linkRouting={inlineCodeLinkRouting}
        />,
        { wrapper },
      );
      expect(
        (await screen.findByRole("link", { name: "report" })).getAttribute(
          "href",
        ),
      ).toBe(`M4:${REPORT}`);
      await screen.findByRole("link", { name: `M4:${REPORT}` });
      expect(screen.queryByRole("link", { name: "u" })).toBeNull();
    });

    it("resolves ~/ against the named machine's home directory", async () => {
      const directory = vi.spyOn(sdk.hosts, "directory").mockResolvedValue({
        directory: "/home/m5",
        parent: "/home",
        entries: [],
        roots: ["/"],
      });
      const { pathsExist, wrapper } = machineHostWrapper({
        host_m5: ["/home/m5/notes/todo.md"],
      });
      render(
        <MarkdownPreview
          content="Notes in M5:~/notes/todo.md:3."
          linkRouting={inlineCodeLinkRouting}
        />,
        { wrapper },
      );
      expect(
        (
          await screen.findByRole("link", { name: "M5:~/notes/todo.md:3" })
        ).getAttribute("href"),
      ).toBe("M5:/home/m5/notes/todo.md:3");
      expect(directory).toHaveBeenCalledOnce();
      expect(directory.mock.calls[0]![0]).toMatchObject({ hostId: "host_m5" });
      expect(checkedPaths(pathsExist)).toEqual({
        host_m5: ["/home/m5/notes/todo.md"],
      });
    });

    it("opens ~/ links from the home directory of the thread's machine or the named one", async () => {
      const directory = vi
        .spyOn(sdk.hosts, "directory")
        .mockImplementation(async ({ hostId }) => ({
          directory: hostId === "host_m5" ? "/home/m5" : "/home/me",
          parent: "/home",
          entries: [],
          roots: ["/"],
        }));
      const { pathsExist, wrapper } = machineHostWrapper({});
      for (const allowHtml of [false, true]) {
        const { unmount } = render(
          <MarkdownPreview
            allowHtml={allowHtml}
            content="[todo](~/notes/todo.md:3), [m5](M5:~/a.md), [m9](M9:~/a.md) and [dir](~/notes/)."
            linkRouting={inlineCodeLinkRouting}
          />,
          { wrapper },
        );
        expect(
          (await screen.findByRole("link", { name: "todo" })).getAttribute(
            "href",
          ),
        ).toBe("file:///home/me/notes/todo.md#L3");
        expect(
          (await screen.findByRole("link", { name: "m5" })).getAttribute(
            "href",
          ),
        ).toBe("M5:/home/m5/a.md");
        expect(screen.queryByRole("link", { name: "m9" })).toBeNull();
        fireEvent.click(screen.getByRole("link", { name: "m5" }));
        expect(
          inlineCodeLinkRouting.localFile.onOpenLink,
        ).toHaveBeenLastCalledWith({
          path: "/home/m5/a.md",
          lineRange: null,
          machine: "M5",
          openTargetId: null,
        });
        unmount();
      }
      expect(
        [...new Set(directory.mock.calls.map(([{ hostId }]) => hostId))].sort(),
      ).toEqual([LOCAL_FILE_TEST_HOST_ID, "host_m5"]);
      expect(pathsExist).not.toHaveBeenCalled();
    });

    it("keeps unprefixed ~/ links plain without a host for the thread", () => {
      const directory = vi.spyOn(sdk.hosts, "directory");
      const { wrapper } = machineHostWrapper({});
      const { container } = render(
        <MarkdownPreview
          content="[todo](~/notes/todo.md)"
          linkRouting={workspaceLinkRouting}
        />,
        { wrapper },
      );
      expect(screen.queryByRole("link")).toBeNull();
      expect(container.textContent).toBe("todo");
      expect(directory).not.toHaveBeenCalled();
    });

    it("keeps machine paths plain where links stay inside a root", async () => {
      const { pathsExist, wrapper } = machineHostWrapper({
        host_m4: ["/workspace/a.md"],
      });
      render(
        <MarkdownPreview
          content="See M4:/workspace/a.md and [a](M4:/workspace/a.md) and /workspace/a.md."
          linkRouting={{
            localFile: {
              ...inlineCodeLinkRouting.localFile,
              hostId: "host_m4",
              absoluteLinks: { kind: "contained", rootPath: "/workspace" },
            },
          }}
        />,
        { wrapper },
      );
      await screen.findByRole("link", { name: "/workspace/a.md" });
      expect(screen.getAllByRole("link")).toHaveLength(1);
      expect(checkedPaths(pathsExist)).toEqual({
        host_m4: ["/workspace/a.md"],
      });
    });
  });

  it("preserves inline commands ending in Markdown paths as code", () => {
    render(
      <MarkdownPreview
        content={
          "Added `orange` and ran `cat things.md`:\n\n```text\nasdf\napple\npear\norange\n```\n\n`cat /workspace/things.md` and `git diff docs/guide.markdown:4`. See [my notes](<notes/my notes.md>)."
        }
        linkRouting={workspaceLinkRouting}
      />,
    );

    for (const command of [
      "cat things.md",
      "cat /workspace/things.md",
      "git diff docs/guide.markdown:4",
    ]) {
      expect(screen.getByText(command).tagName).toBe("CODE");
      expect(screen.queryByRole("link", { name: command })).toBeNull();
    }
    expect(
      screen.getByRole("link", { name: "my notes" }).getAttribute("href"),
    ).toBe("file:///workspace/notes/my%20notes.md");
  });

  it("shows a context menu on local file links when the context provides items", () => {
    const openBuiltin = vi.fn();
    const openFinder = vi.fn();
    const openWithPlugin = vi.fn();
    render(
      <MarkdownLocalFileContextMenuContext.Provider
        value={(link) =>
          link.path.endsWith(".md")
            ? [
                {
                  id: "open-in",
                  items: [
                    {
                      id: "finder",
                      label: "Open in Finder",
                      onSelect: openFinder,
                    },
                  ],
                  label: "Open in",
                  type: "submenu",
                },
                {
                  id: "open-in-separator",
                  type: "separator",
                },
                {
                  id: "builtin",
                  label: "Open with built-in preview",
                  onSelect: openBuiltin,
                },
                {
                  id: "separator",
                  type: "separator",
                },
                {
                  id: "notes:editor",
                  label: "Open with Notes editor",
                  onSelect: openWithPlugin,
                },
              ]
            : null
        }
      >
        <MarkdownPreview
          content="See [notes](/workspace/notes/todo.md) and [app](/workspace/src/app.ts)."
          linkRouting={{
            localFile: {
              hostId: null,
              absoluteLinks: { kind: "trusted-host" },
              onOpenLink: vi.fn(() => true),
            },
          }}
        />
      </MarkdownLocalFileContextMenuContext.Provider>,
    );

    const link = screen.getByRole("link", { name: /notes/ });
    fireEvent.contextMenu(link);
    expect(screen.getByText("Open in")).not.toBeNull();
    fireEvent.click(screen.getByText("Open with Notes editor"));
    expect(openWithPlugin).toHaveBeenCalledTimes(1);
    expect(openFinder).not.toHaveBeenCalled();
    expect(openBuiltin).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByRole("link", { name: /app/ }));
    expect(screen.queryByText(/Open with/)).toBeNull();
  });

  it("keeps file references inside fenced code literal", () => {
    const { container } = render(
      <MarkdownPreview
        content={"```text\nsrc/app.ts:42:3\n```"}
        linkRouting={workspaceLinkRouting}
      />,
    );

    expect(screen.queryByRole("link")).toBeNull();
    expect(requireElement(container, "pre code").textContent).toBe(
      "src/app.ts:42:3",
    );
  });

  it("renders sanitized HTML video and source URLs through local file routing", () => {
    const { container } = render(
      <MarkdownPreview
        allowHtml
        content={
          '<video controls poster="poster.png" title="Demo"><source src="clips/demo.mp4" type="video/mp4"></video>\n\n![image](still.png)\n\n[download](clips/demo.mp4)'
        }
        linkRouting={{
          localImage: {
            absolutePaths: { kind: "trusted-host" },
            relativePaths: { baseDir: "/workspace", rootPath: "/workspace" },
            resolveSrc: ({ path }) =>
              `/content?path=${encodeURIComponent(path)}`,
          },
        }}
      />,
    );
    const video = container.querySelector("video");
    expect(video?.getAttribute("poster")).toBe(
      "/content?path=%2Fworkspace%2Fposter.png",
    );
    expect(video?.querySelector("source")?.getAttribute("src")).toBe(
      "/content?path=%2Fworkspace%2Fclips%2Fdemo.mp4",
    );
    expect(video?.querySelector("source")?.type).toBe("video/mp4");
    expect(video?.controls).toBe(true);
    expect(video?.playsInline).toBe(true);
    expect(video?.preload).toBe("metadata");
    expect(video?.getAttribute("aria-label")).toBe("Demo");
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "download" })).not.toBeNull();
  });

  it("strips unsafe video attributes, URLs, and executable HTML", () => {
    const { container } = render(
      <MarkdownPreview
        allowHtml
        content={
          '<video src="javascript:alert(1)" poster="javascript:alert(1)" onerror="alert(1)" autoplay style="position:fixed"><source src="javascript:alert(1)"></video><script>alert(1)</script><iframe src="https://example.com"></iframe>'
        }
      />,
    );
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    for (const attribute of ["src", "poster", "onerror", "autoplay", "style"]) {
      expect(video?.hasAttribute(attribute)).toBe(false);
    }
    expect(video?.querySelector("source")?.hasAttribute("src")).toBe(false);
    expect(container.querySelector("script, iframe")).toBeNull();
  });

  it("preserves a video element as streaming Markdown grows", () => {
    const content =
      '<video src="https://example.com/clip.mp4" controls></video>\n\n';
    const { container, rerender } = render(
      <MarkdownPreview
        allowHtml
        incrementalBlocks
        content={content + "First"}
      />,
    );
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    rerender(
      <MarkdownPreview
        allowHtml
        incrementalBlocks
        content={content + "First paragraph grows"}
      />,
    );
    expect(container.querySelector("video")).toBe(video);
  });

  it("keeps video HTML disabled when not opted in and suppresses media in text-only previews", () => {
    const content =
      '<video src="https://example.com/clip.mp4" title="Demo"></video>';
    const { container, rerender } = render(
      <MarkdownPreview content={content} />,
    );
    expect(container.querySelector("video")).toBeNull();
    rerender(
      <MarkdownPreview allowHtml content={content} imagePolicy="alt-text" />,
    );
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByText("[Video: Demo]")).not.toBeNull();
  });

  it("routes local Markdown images through the configured content resolver", () => {
    const resolveSrc = vi.fn(
      ({ path }: { path: string }) =>
        `/api/files/content?path=${encodeURIComponent(path)}`,
    );
    const { container } = render(
      <MarkdownPreview
        content={[
          "![absolute](/workspace/generated.png)",
          "![relative](art/chart.png)",
          "![remote](https://example.com/image.png)",
        ].join("\n\n")}
        linkRouting={{
          localImage: {
            absolutePaths: { kind: "trusted-host" },
            relativePaths: {
              baseDir: "/workspace",
              rootPath: "/workspace",
            },
            resolveSrc,
          },
        }}
      />,
    );

    expect(
      container.querySelector('img[alt="absolute"]')?.getAttribute("src"),
    ).toBe("/api/files/content?path=%2Fworkspace%2Fgenerated.png");
    expect(
      container.querySelector('img[alt="relative"]')?.getAttribute("src"),
    ).toBe("/api/files/content?path=%2Fworkspace%2Fart%2Fchart.png");
    expect(
      container.querySelector('img[alt="remote"]')?.getAttribute("src"),
    ).toBe("https://example.com/image.png");
    expect(resolveSrc).toHaveBeenCalledTimes(2);
  });

  it("keeps absolute app-origin URLs on the app-route path", () => {
    const onOpenLink = vi.fn(() => true);
    const href = `${window.location.origin}/threads/thr_localhost`;

    render(
      <MarkdownPreview
        content={`Open [local thread](${href}).`}
        linkRouting={{ onOpenLink }}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "local thread" }));

    expect(onOpenLink).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "local thread" }).getAttribute("href"),
    ).toBe(href);
  });

  it("scrolls in-page fragment links to their target inside the same preview", () => {
    const onOpenLink = vi.fn(() => true);
    const scrolled: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      scrolled.push(this.id);
    });
    render(
      <>
        <MarkdownPreview
          content="## Plain heading"
          linkRouting={{ headingAnchors: true }}
        />
        <MarkdownPreview
          allowHtml
          content={
            '[Heading](#plain-heading) [Anchor](#block-1) [Missing](#nowhere)\n\n## Plain heading\n\n## Plain heading\n\n<a id="block-1"></a>'
          }
          linkRouting={{ headingAnchors: true, onOpenLink }}
        />
      </>,
    );

    for (const name of ["Heading", "Anchor", "Missing"]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("target")).toBeNull();
      expect(fireEvent.click(link)).toBe(false);
    }

    expect(scrolled).toEqual([
      "user-content-plain-heading",
      "user-content-block-1",
    ]);
    expect(
      document.querySelectorAll('[id="user-content-plain-heading-1"]'),
    ).toHaveLength(1);
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("leaves modified clicks on web links to the platform", () => {
    const onOpenLink = vi.fn(() => true);
    render(
      <MarkdownPreview
        content="[docs](https://example.com/docs)"
        linkRouting={{ onOpenLink }}
      />,
    );
    const link = screen.getByRole("link", { name: "docs" });

    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    expect(onOpenLink).not.toHaveBeenCalled();

    expect(fireEvent.click(link)).toBe(false);
    expect(onOpenLink).toHaveBeenCalledWith({
      href: "https://example.com/docs",
    });
  });

  it("opens web links through the app navigation host when the surface has no link handler", () => {
    const openUrl = vi.fn(() => true);
    render(
      <AppNavigationHostProvider capabilities={{ openUrl }}>
        <MarkdownPreview content="[docs](https://example.com/docs)" />
      </AppNavigationHostProvider>,
    );

    expect(fireEvent.click(screen.getByRole("link", { name: "docs" }))).toBe(
      false,
    );
    expect(openUrl).toHaveBeenCalledWith({ url: "https://example.com/docs" });
  });

  it("routes editor file links to the local file handler with their editor", () => {
    const onOpenLink = vi.fn(() => true);
    const onOpenLocalFileLink = vi.fn(() => true);

    render(
      <MarkdownPreview
        content="Open [review](devin://file/Users/me/.bb/artifacts/thr_1/review.diff) or [cursor](Cursor://file/workspace/My%20App.ts:12:3)."
        linkRouting={{
          localFile: {
            hostId: null,
            absoluteLinks: { kind: "trusted-host" },
            onOpenLink: onOpenLocalFileLink,
          },
          onOpenLink,
        }}
      />,
    );

    const review = screen.getByRole("link", { name: "review" });
    expect(review.getAttribute("href")).toBe(
      "file:///Users/me/.bb/artifacts/thr_1/review.diff",
    );
    fireEvent.click(review);
    fireEvent.click(screen.getByRole("link", { name: "cursor" }));

    expect(onOpenLocalFileLink.mock.calls).toEqual([
      [
        {
          lineRange: null,
          machine: null,
          openTargetId: "devin-desktop",
          path: "/Users/me/.bb/artifacts/thr_1/review.diff",
        },
      ],
      [
        {
          lineRange: { endLineNumber: 12, startLineNumber: 12 },
          machine: null,
          openTargetId: "cursor",
          path: "/workspace/My App.ts",
        },
      ],
    ]);
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("keeps editor file links through the sanitized HTML path", () => {
    const onOpenLocalFileLink = vi.fn(() => true);

    const { container } = render(
      <MarkdownPreview
        allowHtml
        content={
          'Press <kbd>Enter</kbd> for [review](devin://file/tmp/review.diff) or <a href="vscode://file/tmp/a.ts">code</a>, not <a href="javascript:alert(1)">script</a> or <a href="devin://chat-plugin/install?source=https://example.invalid/plugin">install</a>.'
        }
        linkRouting={{
          localFile: {
            hostId: null,
            absoluteLinks: { kind: "trusted-host" },
            onOpenLink: onOpenLocalFileLink,
          },
        }}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "review" }));
    fireEvent.click(screen.getByRole("link", { name: "code" }));

    expect(container.querySelectorAll("a")).toHaveLength(2);
    expect(onOpenLocalFileLink.mock.calls).toEqual([
      [
        {
          lineRange: null,
          machine: null,
          openTargetId: "devin-desktop",
          path: "/tmp/review.diff",
        },
      ],
      [
        {
          lineRange: null,
          machine: null,
          openTargetId: "vscode",
          path: "/tmp/a.ts",
        },
      ],
    ]);
  });

  it("renders links with blocked protocols as inert text", () => {
    const onOpenLink = vi.fn(() => true);
    const onOpenLocalFileLink = vi.fn(() => true);

    const { container } = render(
      <MarkdownPreview
        content={
          "[script](javascript:alert(1)) [data](data:text/html,hi) [unknown](ms-msdt:/id) [install](devin://chat-plugin/install?source=https://example.invalid/plugin) [command](vscode://command/workbench.action.terminal.new) [query](vscode://file/tmp/a.ts?windowId=_blank) [empty]()"
        }
        linkRouting={{
          localFile: {
            hostId: null,
            absoluteLinks: { kind: "trusted-host" },
            onOpenLink: onOpenLocalFileLink,
          },
          onOpenLink,
        }}
      />,
    );

    expect(container.querySelectorAll("a")).toHaveLength(0);
    for (const name of [
      "script",
      "data",
      "unknown",
      "install",
      "command",
      "query",
      "empty",
    ]) {
      fireEvent.click(screen.getByText(name));
    }
    expect(onOpenLink).not.toHaveBeenCalled();
    expect(onOpenLocalFileLink).not.toHaveBeenCalled();
  });

  it("rewrites localhost link hrefs without changing the visible text", () => {
    const displayedText = "http://127.0.0.1:5173";

    render(
      <MarkdownPreview
        content={`Open [${displayedText}](http://127.0.0.1:5173/demo).`}
      />,
    );

    const link = screen.getByRole("link", { name: displayedText });
    expect(link.getAttribute("href")).toBe(
      `${window.location.protocol}//${window.location.hostname}:5173/demo`,
    );
  });

  it.each([false, true])(
    "keeps links and inline code mounted when link routing and thread mentions change identity (incrementalBlocks=%s)",
    (incrementalBlocks) => {
      const content =
        "See [docs](https://example.com/docs) and `inline_code` here.";
      const routing = (): MarkdownLinkRouting => ({
        onOpenLink: () => true,
        localImage: {
          absolutePaths: { kind: "trusted-host" },
          resolveSrc: ({ path }) => `/files${path}`,
        },
      });
      const { container, rerender } = render(
        <MarkdownPreview
          content={content}
          incrementalBlocks={incrementalBlocks}
          linkRouting={routing()}
          threadMentions={{ mentions: [], preserveSoftBreaks: false }}
        />,
      );
      const link = screen.getByRole("link", { name: "docs" });
      const code = container.querySelector("code");

      rerender(
        <MarkdownPreview
          content={content}
          incrementalBlocks={incrementalBlocks}
          linkRouting={routing()}
          threadMentions={{ mentions: [], preserveSoftBreaks: false }}
        />,
      );

      expect(screen.getByRole("link", { name: "docs" })).toBe(link);
      expect(container.querySelector("code")).toBe(code);
    },
  );

  it("routes a link through the latest handler after routing changes", () => {
    const content = "See [docs](https://example.com/docs).";
    const first = vi.fn(() => true);
    const second = vi.fn(() => true);
    const { rerender } = render(
      <MarkdownPreview content={content} linkRouting={{ onOpenLink: first }} />,
    );

    rerender(
      <MarkdownPreview
        content={content}
        linkRouting={{ onOpenLink: second }}
      />,
    );
    fireEvent.click(screen.getByRole("link", { name: "docs" }));

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("renders single-dollar inline math with KaTeX", async () => {
    const { container } = render(
      <MarkdownPreview content={"Energy is $E = mc^2$ and $x$, not $$y$$."} />,
    );

    await waitFor(() =>
      expect(container.querySelectorAll(".katex")).toHaveLength(3),
    );
    expect(container.querySelector(".katex-display")).toBeNull();
  });

  it.each([
    ["Half is $1/2$ here.", "1/2"],
    ["Grows as $2^n$ steps.", "2^n"],
    ["Rate $0.5x$ overall.", "0.5x"],
    ["Exactly $0.25$ of it.", "0.25"],
  ])("renders digit-led math in %j", async (content, tex) => {
    const { container } = render(<MarkdownPreview content={content} />);

    await waitFor(() =>
      expect(container.querySelectorAll(".katex")).toHaveLength(1),
    );
    expect(container.querySelector("annotation")?.textContent).toBe(tex);
  });

  it("keeps a dollar amount literal beside single-dollar math", async () => {
    const { container } = render(
      <MarkdownPreview content={"It costs $5 and $\\alpha$ more."} />,
    );

    await waitFor(() =>
      expect(container.querySelectorAll(".katex")).toHaveLength(1),
    );
    expect(container.textContent).toContain("It costs $5 and ");
  });

  it.each([false, true])(
    "preserves code spans after currency with incrementalBlocks=%s",
    (incrementalBlocks) => {
      const content = [
        'so chat text like "$5 to $10" was showing up as math (issue #511).',
        "PR #512 fixed that by disabling single-`$` math (`singleDollarTextMath: false` in `markdown-preview.tsx`).",
        "As a result, `$x$` shows as raw TeX everywhere: in chat and in opened `.md` files, since both use the same `MarkdownPreview`. Only `$$…$$` renders.",
      ].join(" ");
      const { container } = render(
        <MarkdownPreview
          content={content}
          incrementalBlocks={incrementalBlocks}
        />,
      );

      expect(
        Array.from(
          container.querySelectorAll("code"),
          (node) => node.textContent,
        ),
      ).toEqual([
        "$",
        "singleDollarTextMath: false",
        "markdown-preview.tsx",
        "$x$",
        ".md",
        "MarkdownPreview",
        "$$…$$",
      ]);
      expect(container.textContent).toBe(content.replaceAll("`", ""));
      expect(container.querySelector(".katex, .katex-error")).toBeNull();
    },
  );

  it.each([
    ["Pay $5 for `$x$`, then $y$.", "$x$"],
    ["Pay $5 for ``a `$x$` sample``, then $y$.", "a `$x$` sample"],
    ["Pay $5 for\n`$x$`, then $y$.", "$x$"],
  ])("keeps code and math separate in %j", async (content, code) => {
    const { container } = render(<MarkdownPreview content={content} />);

    await waitFor(() =>
      expect(container.querySelectorAll(".katex")).toHaveLength(1),
    );
    expect(container.querySelector("code")?.textContent).toBe(code);
    expect(container.querySelector("annotation")?.textContent).toBe("y");
    expect(container.textContent).toContain("Pay $5 for");
    expect(container.querySelector(".katex-error")).toBeNull();
  });

  it.each([
    ["It went from $5 to $10 last week.", "$5 to $10"],
    ["Pay $5, then $10.", "$5, then $10"],
    ["Between $20,000 and $30,000 a year.", "$20,000 and $30,000"],
    ["A $5/$10 split.", "$5/$10"],
    [
      "About $0.04 of calls, at 327,000 of 500,000 µ$ today.",
      "$0.04 of calls, at 327,000 of 500,000 µ$ today",
    ],
    ["Costs $5; limit is 10 µ$ today.", "$5; limit is 10 µ$"],
    ["Up to $1,200.50! Then x$ more.", "$1,200.50! Then x$"],
    ["Spaced $ x $ stays literal.", "$ x $"],
    ["Inline `$x$` code stays literal.", "$x$"],
  ])("leaves %j as literal text", (content, literal) => {
    const { container } = render(<MarkdownPreview content={content} />);

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain(literal);
  });

  it("leaves escaped dollar amounts as literal text", () => {
    const { container } = render(
      <MarkdownPreview content={"It went from \\$5 to \\$10 last week."} />,
    );

    expect(container.querySelector(".katex")).toBeNull();
    expect(container.textContent).toContain("$5");
    expect(container.textContent).toContain("$10");
  });

  it("renders math while still sanitizing untrusted HTML when allowHtml is set", async () => {
    const { container } = render(
      <MarkdownPreview
        allowHtml
        content={"$$a^2 + b^2 = c^2$$\n\n<script>alert(1)</script>"}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector(".katex")).not.toBeNull(),
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).not.toContain("alert(1)");
  });

  it("contains invalid TeX instead of throwing", async () => {
    const { container } = render(
      <MarkdownPreview content={"Broken: $$\\frac{1}{$$ keeps rendering."} />,
    );

    await waitFor(() =>
      expect(container.querySelector(".katex-error")).not.toBeNull(),
    );
    expect(container.textContent).toContain("keeps rendering.");
  });

  it("closes a display math block whose `$$` delimiters are glued to the TeX (#1778)", async () => {
    const { container } = render(
      <MarkdownPreview
        content={[
          "Before the formula.",
          "",
          "$$T_{\\text{appearance}\\rightarrow\\text{chunk}}",
          "\\approx73\\text{--}146\\text{ ms}$$",
          "",
          "## Content after the formula",
          "",
          "- This should remain a list item.",
          "- [This should remain a link](https://example.com).",
        ].join("\n")}
      />,
    );

    await waitFor(() =>
      expect(container.querySelector(".katex-display")).not.toBeNull(),
    );
    expect(container.querySelector(".katex-error")).toBeNull();
    expect(
      container.querySelector(".katex-display annotation")?.textContent,
    ).toContain("appearance");
    expect(container.querySelector("h2")?.textContent).toBe(
      "Content after the formula",
    );
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(
      container.querySelector('a[href="https://example.com"]')?.textContent,
    ).toBe("This should remain a link");
  });
});

describe("application links", () => {
  it.each([false, true])(
    "preserves explicit links without launching during rendering (HTML: %s)",
    async (allowHtml) => {
      const openApplicationUrl = vi.fn(async () => {});
      vi.stubGlobal("bbDesktop", { openApplicationUrl });
      const url = "reflect://note/Project%20X?tag=a%2Fb";
      render(
        <MarkdownPreview
          allowHtml={allowHtml}
          content={`[Review note](${url}) <kbd>Enter</kbd> [Linear](linear://issue/ABC-123) [Things](things:///show?id=123) ![image](linear://issue/image)`}
        />,
      );
      const link = await screen.findByRole("link", { name: "Review note" });
      expect(link.getAttribute("href")).toBe(url);
      expect(openApplicationUrl).not.toHaveBeenCalled();
      fireEvent.click(link);
      resolveApplicationUrlConfirmation("open");
      await waitFor(() => expect(openApplicationUrl).toHaveBeenCalledWith(url));
      fireEvent(
        screen.getByRole("link", { name: "Linear" }),
        new MouseEvent("auxclick", { bubbles: true, button: 1 }),
      );
      resolveApplicationUrlConfirmation("open");
      await waitFor(() =>
        expect(openApplicationUrl).toHaveBeenCalledWith(
          "linear://issue/ABC-123",
        ),
      );
      expect(document.querySelector('img[src^="linear:"]')).toBeNull();
    },
  );

  it("asks on every click in the browser and cancels without launching", async () => {
    render(
      <>
        <MarkdownPreview content="[Review note](reflect://note/Project%20X)" />
        <ApplicationUrlDialog />
      </>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Review note" }));
    await screen.findByRole("dialog");
    expect(screen.getByText("reflect://note/Project%20X")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("link", { name: "Review note" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
});
