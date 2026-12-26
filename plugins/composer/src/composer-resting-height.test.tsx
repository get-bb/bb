// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY,
  COMPOSER_EDITOR_RESTING_HEIGHT_PROPERTY,
  ComposerEditorSlot,
} from "./ComposerEditorSlot";

const composerCss = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "composer.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

function touchBlock(): string {
  const start = composerCss.indexOf(
    "@media (hover: none) and (pointer: coarse) {",
  );
  if (start < 0) return "";
  let depth = 0;
  for (let index = composerCss.indexOf("{", start); ; index += 1) {
    if (composerCss[index] === "{") depth += 1;
    if (composerCss[index] === "}") depth -= 1;
    if (depth === 0) return composerCss.slice(start, index + 1);
  }
}

function renderEditorSlot(isCompactLayout: boolean) {
  const view = render(
    <ComposerEditorSlot
      editor={null}
      scrollContainerRef={createRef<HTMLDivElement>()}
      inputLocked={false}
      isCompactLayout={isCompactLayout}
      minHeight={68}
      layout="thread"
      resolveMentionLink={undefined}
    />,
  );
  const slot = view.container.querySelector<HTMLElement>(
    "[data-promptbox-editor-scroll]",
  );
  if (slot === null) throw new Error("missing editor slot");
  return slot;
}

afterEach(() => {
  cleanup();
});

describe("follow-up composer resting height", () => {
  it("rests no taller than its pane allows, and never below one line", () => {
    const minHeight = renderEditorSlot(false).style.minHeight;
    expect(minHeight).toBe(
      `min(68px, max(28px, var(${COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY}, 68px)), max(28px, var(${COMPOSER_EDITOR_RESTING_HEIGHT_PROPERTY}, 68px)))`,
    );
  });

  it("keeps the collapsed composer at its fixed row", () => {
    expect(renderEditorSlot(true).style.minHeight).toBe("48px");
  });

  it("sets the resting height on touch screens, and only in a pane too short for the usual composer", () => {
    const declaration = `${COMPOSER_EDITOR_RESTING_HEIGHT_PROPERTY}: calc(40cqh - 4.75rem);`;
    expect(touchBlock()).toMatch(
      /@container thread-pane \(max-height: 23rem\) \{\s*\[data-follow-up-composer\]\s*\{\s*--composer-editor-resting-height: calc\(40cqh - 4\.75rem\);\s*\}\s*\}/u,
    );
    expect(composerCss.split(declaration)).toHaveLength(2);
    expect(composerCss.replace(touchBlock(), "")).not.toContain(
      COMPOSER_EDITOR_RESTING_HEIGHT_PROPERTY,
    );
  });

  it("ends a hint that would not fit in an ellipsis: two lines, one in a pane too short for two", () => {
    const block = touchBlock();
    expect(block).toMatch(
      /\[data-follow-up-composer\]\s*\{[^}]*--composer-hint-lines: 2;/u,
    );
    expect(block).toMatch(
      /@container thread-pane \(max-height: 22rem\) \{\s*\[data-follow-up-composer\]\s*\{\s*--composer-hint-lines: 1;/u,
    );
    expect(block).toMatch(
      /p\.is-editor-empty:first-child::before\s*\{[^}]*overflow: hidden;[^}]*-webkit-line-clamp: var\(--composer-hint-lines\);/u,
    );
  });

  it("leaves the collapsed composer's hint alone", () => {
    const hintRules = touchBlock().match(
      /[^{}]*p\.is-editor-empty:first-child(?:::before)?\s*\{/gu,
    );
    expect(hintRules).toHaveLength(2);
    for (const rule of hintRules ?? []) {
      expect(rule).toContain(
        "[data-promptbox]:not([data-promptbox-collapsed])",
      );
    }
  });
});
