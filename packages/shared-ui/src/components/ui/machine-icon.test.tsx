// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MACHINE_OS_MARKS } from "@bb/domain/machine-icon";
import { Icon } from "./icon";
import { loadMachineOsMarkPaths, MachineKindIcon } from "./machine-icon";
import { MACHINE_OS_MARK_GLYPHS } from "./machine-os-marks";

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) =>
    channel(Number.parseInt(hex.slice(index, index + 2), 16)),
  );
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(left: string, right: string): number {
  const [high, low] = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

beforeAll(loadMachineOsMarkPaths);
afterEach(cleanup);

const LIGHT_CANVAS = "#FFFFFF";
const DARK_CANVAS = "#151515";

describe("MachineKindIcon", () => {
  it("cuts the OS mark's circle out of the kind glyph with a mask unique to each icon", () => {
    const { container } = render(
      <>
        <MachineKindIcon kind="laptop" mark="ubuntu" />
        <MachineKindIcon kind="server" mark="ubuntu" />
      </>,
    );
    const masks = [...container.querySelectorAll("mask")];
    expect(masks).toHaveLength(2);
    expect(masks[0]!.id).not.toBe(masks[1]!.id);
    const circle = masks[0]!.querySelector("circle")!;
    expect([circle.getAttribute("cx"), circle.getAttribute("cy")]).toEqual([
      "17",
      "17",
    ]);
    expect(circle.getAttribute("r")).toBe("8.4");
    const glyph = container.querySelector(`[mask="url(#${masks[0]!.id})"]`);
    expect(glyph?.firstElementChild?.getAttribute("transform")).toBe(
      "translate(-1.2 -1.2) scale(0.82)",
    );
    const mark = container.querySelector("[data-machine-os-mark]")!;
    expect(mark.getAttribute("transform")).toBe(
      "translate(17 17) scale(0.5416666666666666) translate(-12 -12)",
    );
    expect(mark.getAttribute("style")).toContain(
      "light-dark(rgb(233, 84, 32), rgb(233, 84, 32))",
    );
  });

  it("draws the Windows mark smaller and a plain full-size glyph without an OS", () => {
    const { container } = render(
      <>
        <MachineKindIcon kind="desktop" mark="windows" />
        <MachineKindIcon kind="cloud" mark={null} />
      </>,
    );
    const [windows, plain] = [...container.querySelectorAll("svg")];
    expect(
      windows!
        .querySelector("[data-machine-os-mark]")!
        .getAttribute("transform"),
    ).toContain(`scale(${(13 * 0.85) / 24})`);
    expect(plain!.querySelector("mask")).toBeNull();
    expect(plain!.querySelector("[data-machine-os-mark]")).toBeNull();
    expect(plain!.querySelector("g")).toBeNull();
  });

  it("renders through Icon for machine icon names", () => {
    const { container } = render(
      <Icon name="machine:laptop:omarchy" className="size-4" />,
    );
    const svg = container.querySelector("svg")!;
    expect(svg.dataset.machineKind).toBe("laptop");
    expect(svg.dataset.machineOs).toBe("omarchy");
    expect(svg.getAttribute("class")).toContain("size-4");
  });
});

describe("OS mark colors", () => {
  it.each(MACHINE_OS_MARKS)(
    "%s has 3:1 contrast on the light and dark canvas",
    (mark) => {
      const glyph = MACHINE_OS_MARK_GLYPHS[mark];
      expect(contrast(glyph.light, LIGHT_CANVAS)).toBeGreaterThanOrEqual(3);
      expect(contrast(glyph.dark, DARK_CANVAS)).toBeGreaterThanOrEqual(3);
    },
  );
});
