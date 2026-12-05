import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  MAX_FIXTURE_SCALE,
  ProductMap,
  spatialFixtureScale,
} from "../src/product-map";
import {
  annotationChipCounterScale,
  MAX_CHIP_COUNTER_SCALE,
} from "../src/annotation";
import { SURFACE_GROUPS } from "../src/surfaces";
import {
  AppShellWireframe,
  CommandPaletteWireframe,
  ComposeScreenWireframe,
  RealComposerAnnotated,
  SettingsWireframe,
  ExtensionsPluginPageWireframe,
  SurfaceMapContext,
  type SurfaceMapState,
} from "../src/wireframes";

const mapState: SurfaceMapState = {
  activeId: null,
  setActiveId: vi.fn(),
  expandedId: null,
  numberOf: () => 1,
};

function renderWireframe(
  node: ReactNode,
  state: SurfaceMapState = mapState,
): string {
  return renderToStaticMarkup(
    createElement(SurfaceMapContext.Provider, { value: state }, node),
  );
}

function guideSurfaceIds(markup: string): string[] {
  return [
    ...new Set(
      [...markup.matchAll(/data-guide-(?:region|target)="([^"]+)"/g)].map(
        (match) => match[1]!,
      ),
    ),
  ].sort();
}

describe("guide fixture boundaries", () => {
  it("draws exactly the surfaces of each visual group on its fixture", () => {
    const fixtures: Record<string, ReactNode[]> = {
      "app-shell": [createElement(AppShellWireframe)],
      "command-palette": [createElement(CommandPaletteWireframe)],
      composer: [createElement(RealComposerAnnotated)],
      home: [
        createElement(ComposeScreenWireframe),
        createElement(ComposeScreenWireframe, { panel: true }),
      ],
      settings: [createElement(SettingsWireframe)],
      extensions: [createElement(ExtensionsPluginPageWireframe)],
    };
    const visualGroups = SURFACE_GROUPS.filter(
      (group) => group.id !== "headless",
    );
    expect(visualGroups.map((group) => group.id).sort()).toEqual(
      Object.keys(fixtures).sort(),
    );
    for (const group of visualGroups) {
      const markup = fixtures[group.id]!.map((node) =>
        renderWireframe(node),
      ).join("");
      expect(guideSurfaceIds(markup), group.id).toEqual(
        group.surfaces.map((surface) => surface.id).sort(),
      );
    }
  });

  it("scales every spatial fixture together and reflows only the capability grid", () => {
    const markup = renderToStaticMarkup(createElement(ProductMap));

    expect(
      markup.match(/data-guide-responsive-strategy="scale-together"/g),
    ).toHaveLength(6);
    expect(
      markup.match(/data-guide-responsive-strategy="reflow"/g),
    ).toHaveLength(1);
    expect(spatialFixtureScale(360, 720)).toBe(0.5);
    expect(spatialFixtureScale(720, 720)).toBe(1);
    expect(spatialFixtureScale(1280, 720)).toBe(MAX_FIXTURE_SCALE);
    expect(spatialFixtureScale(1280, 720, 700, 700)).toBe(1);
    expect(spatialFixtureScale(1280, 720, 350, 700)).toBe(0.5);
    expect(spatialFixtureScale(1280, 720, 7000, 700)).toBe(MAX_FIXTURE_SCALE);
    expect(spatialFixtureScale(360, 720, 7000, 700)).toBe(0.5);
  });

  it("keeps annotation chips legible while the fixture shrinks under them", () => {
    expect(annotationChipCounterScale(0.5)).toBe(2);
    expect(annotationChipCounterScale(0.8)).toBeCloseTo(1.25, 10);
    for (const scale of [0.5, 0.6, 0.8, 0.95]) {
      expect(scale * annotationChipCounterScale(scale)).toBeCloseTo(1, 10);
    }
    expect(annotationChipCounterScale(1)).toBe(1);
    expect(annotationChipCounterScale(MAX_FIXTURE_SCALE)).toBe(1);
    expect(annotationChipCounterScale(0.2)).toBe(MAX_CHIP_COUNTER_SCALE);
    expect(annotationChipCounterScale(0)).toBe(1);
    expect(annotationChipCounterScale(Number.NaN)).toBe(1);

    const markup = renderToStaticMarkup(createElement(ProductMap));
    expect(markup).toContain("--guide-chip-scale");
    expect(markup).toContain("scale-[var(--guide-chip-scale,1)]");
  });

  it("never nests one annotation link inside another", () => {
    const markup = renderWireframe(createElement(AppShellWireframe));
    let anchorDepth = 0;

    for (const tag of markup.matchAll(/<a(?:\s[^>]*)?>|<\/a>/g)) {
      if (tag[0].startsWith("</")) {
        anchorDepth -= 1;
      } else {
        expect(anchorDepth).toBe(0);
        anchorDepth += 1;
      }
    }

    expect(anchorDepth).toBe(0);
  });
});
