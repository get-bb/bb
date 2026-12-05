// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Bar, BarChart, XAxis, YAxis } from "recharts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "./chart";

const config = {
  desktop: { label: "Desktop visits", color: "#2563eb" },
  mobile: { label: "Mobile visits", color: "#60a5fa" },
} satisfies ChartConfig;

const data = [
  { month: "January", desktop: 186, mobile: 80 },
  { month: "February", desktop: 305, mobile: 200 },
];

class FixedSizeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          contentRect: { width: 480, height: 240 } as DOMRectReadOnly,
        } as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FixedSizeResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 480,
    bottom: 240,
    width: 480,
    height: 240,
    toJSON: () => ({}),
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ChartContainer", () => {
  it("renders tooltip and legend content from the chart config", async () => {
    const { container } = render(
      <ChartContainer config={config} className="h-[240px] w-[480px]">
        <BarChart accessibilityLayer data={data}>
          <XAxis dataKey="month" />
          <Bar dataKey="desktop" fill="var(--color-desktop)" />
          <Bar dataKey="mobile" fill="var(--color-mobile)" />
          <ChartTooltip
            active
            defaultIndex={1}
            content={<ChartTooltipContent />}
          />
          <ChartLegend content={<ChartLegendContent />} />
        </BarChart>
      </ChartContainer>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("Desktop visits")).toHaveLength(2);
    });
    expect(screen.getAllByText("Mobile visits")).toHaveLength(2);
    const tooltip = container.querySelector<HTMLElement>(
      ".recharts-tooltip-wrapper",
    );
    expect(tooltip).not.toBeNull();
    if (tooltip === null) return;
    expect(within(tooltip).getByText("February")).toBeDefined();
    expect(within(tooltip).getByText("Desktop visits")).toBeDefined();
    expect(within(tooltip).getByText("305")).toBeDefined();
    expect(within(tooltip).getByText("200")).toBeDefined();
    expect(
      container.querySelector("style")?.textContent?.replace(/\s+/g, " "),
    ).toContain("--color-desktop: #2563eb;");
  });

  it("gives axis tick labels the muted foreground colour", async () => {
    const { container } = render(
      <ChartContainer config={config} className="h-[240px] w-[480px]">
        <BarChart accessibilityLayer data={data}>
          <XAxis dataKey="month" />
          <YAxis />
          <Bar dataKey="desktop" fill="var(--color-desktop)" />
        </BarChart>
      </ChartContainer>,
    );

    await waitFor(() => {
      expect(screen.getByText("February")).toBeDefined();
    });
    const chart = container.querySelector<HTMLElement>("[data-chart]");
    expect(chart).not.toBeNull();
    if (chart === null) return;
    const mutedSelectors = [...chart.classList].flatMap((className) => {
      const match = /^\[&_(.+)\]:fill-muted-foreground$/u.exec(className);
      return match?.[1] === undefined ? [] : [match[1].replaceAll("_", " ")];
    });
    const muted = new Set(
      mutedSelectors.flatMap((selector) => [
        ...chart.querySelectorAll(selector),
      ]),
    );
    const tickLabels = [
      ...chart.querySelectorAll(".recharts-cartesian-axis-tick-labels text"),
    ];
    expect(tickLabels.map((label) => label.textContent)).toContain("February");
    for (const label of tickLabels) {
      expect(muted.has(label)).toBe(true);
    }
  });

  it("lists legend items in the order the chart draws them", async () => {
    render(
      <ChartContainer config={config} className="h-[240px] w-[480px]">
        <BarChart accessibilityLayer data={data}>
          <XAxis dataKey="month" />
          <Bar dataKey="mobile" fill="var(--color-mobile)" />
          <Bar dataKey="desktop" fill="var(--color-desktop)" />
          <ChartLegend content={<ChartLegendContent />} />
        </BarChart>
      </ChartContainer>,
    );

    const mobile = await screen.findByText("Mobile visits");
    const desktop = screen.getByText("Desktop visits");
    expect(
      mobile.compareDocumentPosition(desktop) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
