import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "activity-motion.css"), "utf8");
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

describe("activity-motion.css", () => {
  it("animates only compositor properties, all of them stepped", () => {
    expect(ruleBody("  .bb-motion-spin,\n  .bb-motion-pulse")).toMatch(
      /animation: bb-motion-pulse [\d.]+s steps\(/,
    );
    expect(ruleBody("  .bb-motion-sweep")).toMatch(
      /animation: bb-motion-sweep [\d.]+s steps\(/,
    );
    for (const motion of ["pulse", "sweep"]) {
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

  it("pauses every keyframe motion off screen, in hidden documents and under inert hosts", () => {
    const motion = ":is(.bb-motion-spin, .bb-motion-pulse, .bb-motion-sweep)";
    const paused = flatCss.match(
      /([^{}]+) \{ animation-play-state: paused; \}/,
    )?.[1];
    expect(paused).toContain(`${motion}[data-motion-offscreen]`);
    expect(paused).toContain(`:root[data-bb-document-hidden] ${motion}`);
    expect(paused).toContain(`[inert] ${motion}`);
  });

  it("keeps shine still, with no mask or compositor layer to redraw", () => {
    const shine = ruleBody("  .bb-motion-shine");
    expect(shine).not.toMatch(/mask|will-change|animation/);
    expect(css).not.toMatch(/shine-sweep\.png/);
  });

  it("drops all motion under reduced motion", () => {
    const reduced = flatCss.slice(
      flatCss.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toMatch(
      /\.bb-motion-spin, \.bb-motion-pulse, \.bb-motion-sweep \{ animation: none;/,
    );
  });
});
