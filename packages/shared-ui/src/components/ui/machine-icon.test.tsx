// @vitest-environment jsdom

import { cleanup } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MACHINE_OS_MARKS } from "@bb/domain/machine-icon";
import { loadMachineOsMarkPaths } from "./machine-icon";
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
