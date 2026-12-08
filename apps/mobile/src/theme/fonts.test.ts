import { describe, expect, it } from "vitest";
import * as defaultPlatform from "./font-platform";
import * as iosPlatform from "./font-platform.ios";
import { type FontWeightName, resolveFont } from "./fonts";

const WEIGHTS: readonly FontWeightName[] = [
  "regular",
  "medium",
  "semibold",
  "bold",
];

describe("font platform modules", () => {
  it("export the same names so Metro's .ios pick cannot drift from the default", () => {
    expect(Object.keys(iosPlatform).sort()).toEqual(
      Object.keys(defaultPlatform).sort(),
    );
    for (const weight of WEIGHTS) {
      expect(typeof iosPlatform.SANS_WEIGHTS[weight]).toBe("string");
      expect(typeof defaultPlatform.SANS_WEIGHTS[weight]).toBe("string");
    }
  });
});

describe("resolveFont", () => {
  it("derives weight and family from web-style utility classes", () => {
    expect(resolveFont({ className: "text-sm font-medium" })).toEqual({
      fontFamily: "sans-serif-medium",
      fontWeight: "500",
    });
    expect(
      resolveFont({ className: "font-mono text-xs font-semibold" }),
    ).toEqual({
      fontFamily: "monospace",
      fontWeight: "700",
    });
    expect(resolveFont({ className: "font-bold" }).fontWeight).toBe("700");
  });

  it.each([
    ["regular", "sans-serif", "400"],
    ["medium", "sans-serif-medium", "500"],
    ["semibold", "sans-serif", "700"],
    ["bold", "sans-serif", "700"],
  ] as const)(
    "resolves %s to the default platform's sans face and to monospace",
    (weight, fontFamily, fontWeight) => {
      expect(resolveFont({ weight })).toEqual({ fontFamily, fontWeight });
      expect(resolveFont({ weight, mono: true })).toEqual({
        fontFamily: "monospace",
        fontWeight,
      });
    },
  );

  it("does not match class prefixes loosely", () => {
    expect(resolveFont({ className: "font-mono-medium" })).toEqual({
      fontFamily: "sans-serif",
      fontWeight: "400",
    });
    expect(resolveFont({ className: "font-boldish" }).fontWeight).toBe("400");
  });

  it("lets explicit props override classes", () => {
    expect(
      resolveFont({
        className: "font-mono font-bold",
        weight: "regular",
        mono: false,
      }),
    ).toEqual({ fontFamily: "sans-serif", fontWeight: "400" });
    expect(resolveFont({ className: "font-sans", mono: true }).fontFamily).toBe(
      "monospace",
    );
  });

  it("prefers the heaviest weight when a merged class string carries several", () => {
    expect(resolveFont({ className: "font-medium font-bold" }).fontWeight).toBe(
      "700",
    );
  });
});
