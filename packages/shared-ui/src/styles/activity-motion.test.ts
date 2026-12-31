import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "activity-motion.css"), "utf8");
const sweepPng = readFileSync(join(here, "shine-sweep.png"));
const flatCss = css
  .replace(/\s+/g, " ")
  .replace(/\( /g, "(")
  .replace(/ \)/g, ")");

function ruleBody(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  if (at === -1) throw new Error(`no ${selector} rule in activity-motion.css`);
  return css.slice(at, css.indexOf("}", at));
}

function keyframes(name: string): string {
  const at = css.indexOf(`@keyframes ${name} {`);
  if (at === -1) throw new Error(`no @keyframes ${name}`);
  const end = css.indexOf("\n}", at);
  return css.slice(at, end);
}

function sweepChunks(png: Buffer): { type: string; data: Buffer }[] {
  const chunks: { type: string; data: Buffer }[] = [];
  let at = 8;
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    chunks.push({
      type: png.toString("ascii", at + 4, at + 8),
      data: png.subarray(at + 8, at + 8 + length),
    });
    at += length + 12;
  }
  return chunks;
}

describe("activity-motion.css", () => {
  it("animates only compositor properties, all of them stepped", () => {
    for (const motion of ["spin", "pulse", "sweep"]) {
      expect(ruleBody(`  .bb-motion-${motion}`)).toMatch(
        new RegExp(`animation: bb-motion-${motion} [\\d.]+s steps\\(`),
      );
    }
    for (const motion of ["spin", "pulse", "sweep"]) {
      const frames = keyframes(`bb-motion-${motion}`);
      const properties = [...frames.matchAll(/^\s*([a-z-]+):/gm)].map(
        (match) => match[1],
      );
      expect(properties.length).toBeGreaterThan(0);
      for (const property of properties) {
        expect(["transform", "opacity"]).toContain(property);
      }
    }
  });

  it("fades the spokes of the spinner glyphs so each step looks different", () => {
    expect(ruleBody("  .bb-motion-spin")).toMatch(/ steps\(8\) /);
    expect(flatCss).toMatch(
      /\.bb-motion-spin:has\(> :is\(\[data-icon="Spinner"\], \[data-icon="Loading"\]\)\) \{ -webkit-mask-image: conic-gradient\([^;]+; mask-image: conic-gradient\(/,
    );
  });

  it("stops every keyframe motion off screen, in hidden documents and under inert hosts", () => {
    const motion = ":is(.bb-motion-spin, .bb-motion-pulse, .bb-motion-sweep)";
    const stopped = flatCss.match(
      /([^{}]+\[data-motion-offscreen\][^{}]+) \{ animation: none; \}/,
    )?.[1];
    expect(stopped).toContain(`${motion}[data-motion-offscreen]`);
    expect(stopped).toContain(`:root[data-bb-document-hidden] ${motion}`);
    expect(stopped).toContain(`[inert] ${motion}`);
  });

  it("sweeps shine with the animated mask image instead of a CSS animation", () => {
    const shine = ruleBody("  .bb-motion-shine");
    expect(shine).toMatch(
      /-webkit-mask-image:\s*url\("\.\/shine-sweep\.png"\);/,
    );
    expect(shine).toMatch(/(?<!-)mask-image:\s*url\("\.\/shine-sweep\.png"\);/);
    expect(shine).toMatch(/(?<!-)mask-size:\s*100% 100%;/);
    expect(shine).toMatch(/(?<!-)mask-repeat:\s*no-repeat;/);
    expect(shine).toMatch(/will-change:\s*transform;/);
    expect(shine).not.toMatch(/animation/);
  });

  it("drops the shine mask off screen, in hidden documents and under inert or aria-hidden hosts", () => {
    const rule = flatCss.match(
      /\.bb-motion-shine\[data-motion-offscreen\], :root\[data-bb-document-hidden\] \.bb-motion-shine, \[inert\] \.bb-motion-shine, \[aria-hidden="true"\] \.bb-motion-shine \{([^}]*)\}/,
    )?.[1];
    expect(rule).toMatch(/(?<!-)mask-image:\s*none;/);
    expect(rule).toMatch(/-webkit-mask-image:\s*none;/);
    expect(rule).toMatch(/will-change:\s*auto;/);
  });

  it("drops all motion under reduced motion", () => {
    const reduced = flatCss.slice(
      flatCss.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toMatch(
      /\.bb-motion-spin, \.bb-motion-pulse, \.bb-motion-sweep \{ animation: none;/,
    );
    const shine = reduced.match(/\.bb-motion-shine \{([^}]*)\}/)?.[1];
    expect(shine).toMatch(/(?<!-)mask-image:\s*none;/);
  });

  it("ships a looping one-second sweep with few frames, small enough for Vite to inline", () => {
    const chunks = sweepChunks(sweepPng);
    const control = chunks.find((chunk) => chunk.type === "acTL")?.data;
    const frames = chunks.filter((chunk) => chunk.type === "fcTL");
    const seconds = frames.reduce(
      (total, frame) =>
        total + frame.data.readUInt16BE(20) / frame.data.readUInt16BE(22),
      0,
    );

    expect(sweepPng.length).toBeLessThan(4096);
    expect(control?.readUInt32BE(0)).toBe(frames.length);
    expect(control?.readUInt32BE(4)).toBe(0);
    expect(frames.length).toBeLessThanOrEqual(10);
    expect(seconds).toBeCloseTo(1, 5);
  });
});
