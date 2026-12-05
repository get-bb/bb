// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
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
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  observers.length = 0;
  mermaidRender.mockClear();
  mermaidInitialize.mockClear();
  mermaidDetectors.registered = false;
  clearMermaidRenderCache();
});

afterEach(() => {
  cleanup();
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

  it("debounces streaming source updates and keeps the previous diagram on screen meanwhile", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
    );
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);

    view.rerender(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A-->" />,
    );
    await flushRenders();
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS - 50);
    });
    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    await flushRenders();
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS - 50);
    });
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    expect(
      view.container.querySelector('svg[data-source="graph TD; A"]'),
    ).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(mermaidRender.mock.calls[1]?.[1]).toBe("graph TD; A-->B");
    expect(
      view.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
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

describe("MarkdownMermaidDiagram Mermaid config", () => {
  async function renderedConfig(source: string) {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="dark" source={source} />,
    );
    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    return mermaidInitialize.mock.calls.at(-1)?.[0];
  }

  it("keeps Mermaid 11's flowchart label wrapping and node widths on the dagre layout", async () => {
    const config = await renderedConfig("flowchart LR\n  A --> B");

    expect(config).toMatchObject({
      flowchart: { minNodeWidth: 0, wrappingWidth: 200 },
      layout: "dagre",
      look: "classic",
    });
  });

  it("lays out mindmaps radially with cose-bilkent instead of dagre", async () => {
    const config = await renderedConfig("mindmap\n  root((bb))\n    A\n    B");

    expect(config).toMatchObject({ layout: "cose-bilkent", look: "classic" });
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
