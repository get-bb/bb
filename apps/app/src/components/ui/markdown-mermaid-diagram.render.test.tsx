// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownMermaidDiagram } from "./markdown-mermaid-diagram";
import {
  buildMermaidRenderCacheKey,
  clearMermaidRenderCache,
  getMermaidRenderCacheSize,
  MERMAID_RENDER_CACHE_LIMIT,
  MERMAID_SOURCE_RENDER_DEBOUNCE_MS,
  readMermaidRenderCache,
  storeMermaidRenderCache,
} from "./markdown-mermaid-render-cache";

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));
vi.mock("@/components/ui/app-toast", () => ({
  appToast: toastMocks,
}));

const rasterizeSvgToPngMock = vi.hoisted(() => vi.fn());
vi.mock("./markdown-mermaid-image.js", () => ({
  rasterizeSvgToPng: rasterizeSvgToPngMock,
}));

const mermaidRender = vi.hoisted(() =>
  vi.fn(async (id: string, source: string) => ({
    svg: `<svg id="${id}" data-source="${source}"></svg>`,
    bindFunctions: undefined,
  })),
);
const mermaidInitialize = vi.hoisted(() =>
  vi.fn((_config: Record<string, unknown>) => undefined),
);
const mermaidDetectors = vi.hoisted(() => ({ registered: false }));
mermaidInitialize.mockImplementation(() => {
  mermaidDetectors.registered = true;
});
vi.mock("./markdown-mermaid-loader.js", () => ({
  loadMermaid: async () => ({
    detectType: (source: string) => {
      const keyword = source.trim().split(/\s/u)[0];
      if (!mermaidDetectors.registered || !keyword) {
        throw new Error("No diagram type detected");
      }
      return keyword === "flowchart" ? "flowchart-v2" : keyword;
    },
    initialize: mermaidInitialize,
    render: mermaidRender,
  }),
}));

type ObserverCallback = (
  entries: { isIntersecting: boolean; target: Element }[],
) => void;
const observers: {
  callback: ObserverCallback;
  targets: Set<Element>;
  disconnected: boolean;
}[] = [];
class FakeIntersectionObserver {
  private readonly record: (typeof observers)[number];
  constructor(callback: ObserverCallback) {
    this.record = { callback, targets: new Set(), disconnected: false };
    observers.push(this.record);
  }
  observe(target: Element) {
    this.record.targets.add(target);
  }
  unobserve(target: Element) {
    this.record.targets.delete(target);
  }
  disconnect() {
    this.record.disconnected = true;
    this.record.targets.clear();
  }
  takeRecords() {
    return [];
  }
}

function enterViewport(target: Element) {
  for (const observer of observers) {
    if (observer.targets.has(target)) {
      observer.callback([{ isIntersecting: true, target }]);
    }
  }
}

function diagramContainer(container: HTMLElement): Element {
  const element = container.firstElementChild;
  if (element === null) {
    throw new Error("diagram container did not render");
  }
  return element;
}

async function flushRenders() {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

async function renderVisibleDiagram(source = "graph TD; A-->B") {
  const view = render(
    <MarkdownMermaidDiagram preferredTheme="light" source={source} />,
  );
  act(() => {
    enterViewport(diagramContainer(view.container));
  });
  await flushRenders();
  return view;
}

function openCopyMenu(trigger: HTMLElement): HTMLElement {
  fireEvent.keyDown(trigger, { key: "Enter" });
  return screen.getByRole("menu");
}

function installBrowserPngClipboard(write: ReturnType<typeof vi.fn>) {
  const items: Record<string, Blob | Promise<Blob>>[] = [];
  vi.stubGlobal(
    "ClipboardItem",
    class TestClipboardItem {
      constructor(data: Record<string, Blob | Promise<Blob>>) {
        items.push(data);
      }
    },
  );
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write, writeText },
  });
  return { items, writeText };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  observers.length = 0;
  mermaidRender.mockClear();
  mermaidInitialize.mockClear();
  mermaidDetectors.registered = false;
  clearMermaidRenderCache();
  rasterizeSvgToPngMock
    .mockReset()
    .mockResolvedValue("data:image/png;base64,cG5n");
  toastMocks.error.mockReset();
  toastMocks.success.mockReset();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });
});

afterEach(() => {
  cleanup();
  document.body.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("MarkdownMermaidDiagram render gating", () => {
  it("restores contrast for flowchart node and subgraph fills without overriding explicit label colors", async () => {
    mermaidRender.mockResolvedValueOnce({
      svg: `<svg aria-roledescription="flowchart-v2">
        <g class="cluster">
          <rect style="fill:rgb(255, 243, 205) !important" />
          <g class="cluster-label"><foreignObject><span class="nodeLabel">Subgraph</span></foreignObject></g>
        </g>
        <g class="node">
          <rect class="label-container" style="fill:rgb(252, 228, 236)" />
          <g class="label"><foreignObject><span class="nodeLabel">Inherited</span></foreignObject></g>
        </g>
        <g class="node">
          <rect class="label-container" style="fill:rgb(229, 234, 255)" />
          <g class="label"><foreignObject><span class="nodeLabel" style="color:rgb(241, 242, 243)">Explicit</span></foreignObject></g>
        </g>
        <g class="node">
          <rect class="label-container" />
          <g class="label"><foreignObject><span class="nodeLabel">Default</span></foreignObject></g>
        </g>
      </svg>`,
      bindFunctions: undefined,
    });
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="dark" source="flowchart LR; A" />,
    );
    view.container.style.color = "rgb(193, 193, 193)";
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();

    expect(getComputedStyle(view.getByText("Inherited")).color).toBe(
      "rgb(0, 0, 0)",
    );
    expect(getComputedStyle(view.getByText("Subgraph")).color).toBe(
      "rgb(0, 0, 0)",
    );
    expect(getComputedStyle(view.getByText("Explicit")).color).toBe(
      "rgb(241, 242, 243)",
    );
    expect(getComputedStyle(view.getByText("Default")).color).toBe(
      "rgb(193, 193, 193)",
    );
  });

  it("does not render until the diagram nears the viewport and shares one observer across diagrams", async () => {
    const first = render(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    const second = render(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; C-->D"
      />,
    );
    await flushRenders();
    expect(mermaidRender).not.toHaveBeenCalled();
    expect(observers.filter((observer) => !observer.disconnected)).toHaveLength(
      1,
    );

    act(() => {
      enterViewport(diagramContainer(first.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    expect(mermaidRender.mock.calls[0]?.[1]).toBe("graph TD; A-->B");
    expect(
      first.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
    expect(second.container.querySelector("svg[data-source]")).toBeNull();
  });

  it("does not let Mermaid remove the displayed SVG while rendering an update", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
    );
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    const previousSvg = view.container.querySelector("svg[data-source]");
    expect(previousSvg).not.toBeNull();

    let finishRender: (() => void) | undefined;
    mermaidRender.mockImplementationOnce((id, source) => {
      document.getElementById(id)?.remove();
      return new Promise((resolve) => {
        finishRender = () =>
          resolve({
            svg: `<svg id="${id}" data-source="${source}"></svg>`,
            bindFunctions: undefined,
          });
      });
    });
    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("svg[data-source]")?.outerHTML).toBe(
      previousSvg?.outerHTML,
    );

    await act(async () => finishRender?.());
    await flushRenders();
    expect(
      view.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
  });

  it("keeps the last successful diagram when a streaming source update cannot render", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
    );
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    const previousSvg = view.container.querySelector("svg[data-source]");
    expect(previousSvg).not.toBeNull();

    mermaidRender.mockRejectedValueOnce(new Error("Incomplete Mermaid input"));
    view.rerender(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A-->" />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("svg[data-source]")?.outerHTML).toBe(
      previousSvg?.outerHTML,
    );

    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(
      view.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
  });

  it("shows source when no diagram has rendered successfully and recovers on valid input", async () => {
    mermaidRender.mockRejectedValueOnce(new Error("Incomplete Mermaid input"));
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A[" />,
    );
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(view.container.querySelector("code")?.textContent).toBe(
      "graph TD; A[",
    );
    expect(view.queryByText("Rendering diagram...")).toBeNull();

    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A[Start]"
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(view.container.querySelector("svg[data-source]")).not.toBeNull();
    expect(view.container.querySelector("code")).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "ignores a superseded render that later %ss",
    async (outcome) => {
      const view = render(
        <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
      );
      act(() => {
        enterViewport(diagramContainer(view.container));
      });
      await flushRenders();

      let finishRender: (() => void) | undefined;
      mermaidRender.mockImplementationOnce(
        (id, source) =>
          new Promise((resolve, reject) => {
            finishRender = () => {
              if (outcome === "reject") {
                reject(new Error("Superseded render"));
              } else {
                resolve({
                  svg: `<svg id="${id}" data-source="${source}"></svg>`,
                  bindFunctions: undefined,
                });
              }
            };
          }),
      );
      view.rerender(
        <MarkdownMermaidDiagram
          preferredTheme="light"
          source="graph TD; A-->B"
        />,
      );
      await act(async () => {
        vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
      });
      await flushRenders();
      view.rerender(
        <MarkdownMermaidDiagram
          preferredTheme="light"
          source="graph TD; A-->B-->C"
        />,
      );
      await act(async () => {
        vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
      });
      await flushRenders();
      const currentSvg = view.container.querySelector(
        'svg[data-source="graph TD; A-->B-->C"]',
      );
      expect(currentSvg).not.toBeNull();
      await act(async () => finishRender?.());
      await flushRenders();
      expect(view.container.querySelector("svg[data-source]")).toBe(currentSvg);
    },
  );

  it("serves a remounted diagram from the render cache without calling mermaid again", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="dark" source="graph TD; X-->Y" />,
    );
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    view.unmount();

    const remounted = render(
      <MarkdownMermaidDiagram preferredTheme="dark" source="graph TD; X-->Y" />,
    );
    expect(
      remounted.container.querySelector('svg[data-source="graph TD; X-->Y"]'),
    ).not.toBeNull();
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);

    remounted.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; X-->Y"
      />,
    );
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
  });
});

describe("MarkdownMermaidDiagram copy and PNG export", () => {
  it.each(["loading", "failed"] as const)(
    "copies source without a success toast while the diagram is %s",
    async (state) => {
      const source = "graph TD; A-->B";
      const { writeText } = installBrowserPngClipboard(vi.fn());
      let view;
      if (state === "failed") {
        mermaidRender.mockRejectedValueOnce(new Error("Invalid Mermaid"));
        view = await renderVisibleDiagram(source);
        expect(view.container.querySelector("code")?.textContent).toBe(source);
      } else {
        view = render(
          <MarkdownMermaidDiagram preferredTheme="light" source={source} />,
        );
        await flushRenders();
        expect(view.getByText("Rendering diagram...")).toBeTruthy();
      }

      const menu = openCopyMenu(view.getByRole("button", { name: "Copy" }));
      expect(
        within(menu).queryByRole("menuitem", { name: "Copy PNG" }),
      ).toBeNull();
      fireEvent.click(
        within(menu).getByRole("menuitem", { name: "Copy source" }),
      );
      await flushRenders();

      expect(writeText).toHaveBeenCalledWith(source);
      expect(toastMocks.success).not.toHaveBeenCalled();
      expect(toastMocks.error).not.toHaveBeenCalled();
      expect(
        view.container.querySelectorAll('[data-icon="Check"]'),
      ).toHaveLength(1);
    },
  );

  it("exports contrast-adjusted SVG with export-only HTML label settings", async () => {
    document.body.style.color = "rgb(255, 255, 255)";
    const rawSvg = `<svg width="100" height="50" aria-roledescription="flowchart-v2">
      <g class="node">
        <rect class="label-container" style="fill:rgb(255, 255, 255)" />
        <g class="label"><foreignObject><span class="nodeLabel">Label</span></foreignObject></g>
      </g>
    </svg>`;
    mermaidRender
      .mockResolvedValueOnce({ svg: rawSvg, bindFunctions: undefined })
      .mockResolvedValueOnce({ svg: rawSvg, bindFunctions: undefined });
    const view = await renderVisibleDiagram("flowchart LR; A");
    const host = diagramContainer(view.container) as HTMLElement;
    host.style.backgroundColor = "rgb(12, 34, 56)";
    const write = vi.fn().mockResolvedValue(undefined);
    const { items, writeText } = installBrowserPngClipboard(write);

    const menu = openCopyMenu(view.getByRole("button", { name: "Copy" }));
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy PNG" }));

    expect(write).toHaveBeenCalledOnce();
    expect(items[0]?.["image/png"]).toBeInstanceOf(Promise);
    await flushRenders();
    expect(rasterizeSvgToPngMock).toHaveBeenCalledOnce();
    const [rasterSvg, rasterOptions] =
      rasterizeSvgToPngMock.mock.calls[0] ?? [];
    expect(typeof rasterSvg).toBe("string");
    expect(rasterSvg).not.toBe(rawSvg);
    const exportedSvg = document.createElement("div");
    exportedSvg.innerHTML = String(rasterSvg);
    const label = exportedSvg.querySelector<HTMLElement>(".nodeLabel");
    expect(label?.style.color).toBe("black");
    expect(rasterOptions).toEqual({ background: "rgb(12, 34, 56)", scale: 2 });

    expect(mermaidInitialize.mock.calls.length).toBeGreaterThanOrEqual(2);
    const liveConfig = mermaidInitialize.mock.calls[0]?.[0];
    const exportConfig = mermaidInitialize.mock.calls.at(-1)?.[0];
    expect(liveConfig).not.toHaveProperty("htmlLabels");
    expect(exportConfig).toMatchObject({
      htmlLabels: false,
      themeVariables: { background: "rgb(12, 34, 56)" },
    });
    expect(exportConfig?.secure).toContain("htmlLabels");
    await expect(items[0]?.["image/png"]).resolves.toBeInstanceOf(Blob);
    expect(writeText).not.toHaveBeenCalled();
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(view.container.querySelectorAll('[data-icon="Check"]')).toHaveLength(
      1,
    );
  });

  it("uses the mindmap layout for PNG export with export-only overrides", async () => {
    const source = "mindmap\n  root((Mind map))\n    Branch";
    const view = await renderVisibleDiagram(source);
    const host = diagramContainer(view.container) as HTMLElement;
    host.style.backgroundColor = "rgb(20, 30, 40)";
    const write = vi.fn().mockResolvedValue(undefined);
    installBrowserPngClipboard(write);

    expect(mermaidInitialize).toHaveBeenCalledTimes(2);
    expect(mermaidInitialize.mock.calls[0]?.[0]).toMatchObject({
      layout: "dagre",
    });
    expect(mermaidInitialize.mock.calls[1]?.[0]).toMatchObject({
      layout: "cose-bilkent",
    });
    expect(mermaidInitialize.mock.calls[1]?.[0]).not.toHaveProperty(
      "htmlLabels",
    );

    const menu = openCopyMenu(view.getByRole("button", { name: "Copy" }));
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy PNG" }));
    await flushRenders();

    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(mermaidRender.mock.calls[1]?.[1]).toBe(source);
    expect(mermaidInitialize).toHaveBeenCalledTimes(4);
    expect(mermaidInitialize.mock.calls[2]?.[0]).toMatchObject({
      htmlLabels: false,
      layout: "dagre",
      themeVariables: { background: "rgb(20, 30, 40)" },
    });
    const exportConfig = mermaidInitialize.mock.calls[3]?.[0];
    expect(exportConfig).toMatchObject({
      htmlLabels: false,
      layout: "cose-bilkent",
      themeVariables: { background: "rgb(20, 30, 40)" },
    });
    expect(exportConfig?.secure).toEqual(
      expect.arrayContaining(["htmlLabels", "secure", "securityLevel"]),
    );
    expect(rasterizeSvgToPngMock).toHaveBeenCalledWith(expect.any(String), {
      background: "rgb(20, 30, 40)",
      scale: 2,
    });
    expect(toastMocks.error).not.toHaveBeenCalled();
  });

  it("uses the dialog viewport background instead of the inline host", async () => {
    const view = await renderVisibleDiagram();
    (diagramContainer(view.container) as HTMLElement).style.backgroundColor =
      "rgb(1, 2, 3)";
    fireEvent.click(view.getByRole("button", { name: "Open Mermaid diagram" }));
    const dialog = screen.getByRole("dialog");
    const viewport = dialog.querySelector<HTMLElement>(".touch-none");
    expect(viewport).not.toBeNull();
    viewport!.style.backgroundColor = "rgb(90, 80, 70)";
    const write = vi.fn().mockResolvedValue(undefined);
    installBrowserPngClipboard(write);

    const menu = openCopyMenu(
      within(dialog).getByRole("button", { name: "Copy" }),
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy PNG" }));
    await flushRenders();

    expect(rasterizeSvgToPngMock).toHaveBeenCalledWith(expect.any(String), {
      background: "rgb(90, 80, 70)",
      scale: 2,
    });
  });

  it.each(["render", "raster"] as const)(
    "reports %s failure without invoking the native clipboard or flashing success",
    async (failure) => {
      const view = await renderVisibleDiagram();
      const copyPng = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("bbDesktop", { copyPng });
      const clipboardItemConstructor = vi.fn();
      vi.stubGlobal(
        "ClipboardItem",
        class TestClipboardItem {
          constructor() {
            clipboardItemConstructor();
          }
        },
      );
      if (failure === "render") {
        mermaidRender.mockRejectedValueOnce(new Error("Export render failed"));
      } else {
        rasterizeSvgToPngMock.mockRejectedValueOnce(
          new Error("Rasterization failed"),
        );
      }

      const menu = openCopyMenu(view.getByRole("button", { name: "Copy" }));
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy PNG" }));
      await flushRenders();

      expect(copyPng).not.toHaveBeenCalled();
      expect(clipboardItemConstructor).not.toHaveBeenCalled();
      expect(toastMocks.error).toHaveBeenCalledWith("Failed to copy image");
      expect(toastMocks.success).not.toHaveBeenCalled();
      expect(view.container.querySelector('[data-icon="Check"]')).toBeNull();
    },
  );

  it("shows an error without a copied check when the clipboard rejects", async () => {
    const view = await renderVisibleDiagram();
    const copyPng = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
    vi.stubGlobal("bbDesktop", { copyPng });

    const menu = openCopyMenu(view.getByRole("button", { name: "Copy" }));
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy PNG" }));
    await flushRenders();

    expect(copyPng).toHaveBeenCalledWith({
      dataUrl: "data:image/png;base64,cG5n",
    });
    expect(toastMocks.error).toHaveBeenCalledWith("Failed to copy image");
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(view.container.querySelector('[data-icon="Check"]')).toBeNull();
  });
});

describe("mermaid render cache", () => {
  it("evicts the least recently used entry past the limit", () => {
    const diagram = { svg: "<svg></svg>", bindFunctions: undefined };
    const keyFor = (index: number) =>
      buildMermaidRenderCacheKey({
        appThemeEpoch: 0,
        preferredTheme: "light",
        source: `graph ${index}`,
      });
    for (let index = 0; index < MERMAID_RENDER_CACHE_LIMIT; index += 1) {
      storeMermaidRenderCache(keyFor(index), diagram);
    }
    expect(readMermaidRenderCache(keyFor(0))).toBe(diagram);
    storeMermaidRenderCache(keyFor(MERMAID_RENDER_CACHE_LIMIT), diagram);
    expect(getMermaidRenderCacheSize()).toBe(MERMAID_RENDER_CACHE_LIMIT);
    expect(readMermaidRenderCache(keyFor(0))).toBe(diagram);
    expect(readMermaidRenderCache(keyFor(1))).toBeNull();
  });
});
