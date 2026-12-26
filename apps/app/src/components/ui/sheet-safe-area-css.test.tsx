// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { Drawer } from "vaul";
import { afterEach, describe, expect, it } from "vitest";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";

const appCss = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "app.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//gu, "");

interface CssRule {
  selector: string;
  body: string;
}

function rulesOutsideEveryAtRule(source: string): CssRule[] {
  const rules: CssRule[] = [];
  let depth = 0;
  let preludeStart = 0;
  let bodyStart = 0;
  let prelude = "";
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === "{") {
      if (depth === 0) {
        prelude = source.slice(preludeStart, index).trim();
        bodyStart = index + 1;
      }
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        if (!prelude.startsWith("@")) {
          rules.push({
            selector: prelude,
            body: source.slice(bodyStart, index),
          });
        }
        preludeStart = index + 1;
      }
    } else if (character === ";" && depth === 0) {
      preludeStart = index + 1;
    }
  }
  return rules;
}

const sheetRule = rulesOutsideEveryAtRule(appCss).find(
  (rule) =>
    /(^|[\s;])right:\s*env\(safe-area-inset-right\)/u.test(rule.body) &&
    /(^|[\s;])left:\s*env\(safe-area-inset-left\)/u.test(rule.body),
);

function vaulDrawer(direction: "bottom" | "right"): HTMLElement {
  render(
    <Drawer.Root open direction={direction}>
      <Drawer.Portal>
        <Drawer.Content aria-describedby={undefined}>
          <Drawer.Title>Threads</Drawer.Title>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>,
  );
  const drawer = document.querySelector<HTMLElement>("[data-vaul-drawer]");
  if (drawer === null) {
    throw new Error("vaul rendered no drawer");
  }
  return drawer;
}

afterEach(() => {
  cleanup();
});

describe("a bottom sheet beside a status strip or sensor housing", () => {
  it("is held between the side safe areas by a rule no utility layer can override", () => {
    expect(sheetRule).toBeDefined();
  });

  it("covers bb's own sheet", () => {
    render(
      <PersistentResponsiveDrawerShell
        open
        onOpenChange={() => {}}
        srLabel="Thread actions"
      >
        <button type="button">Rename</button>
      </PersistentResponsiveDrawerShell>,
    );
    const sheet = document.querySelector<HTMLElement>("[role='dialog']");

    expect(sheet?.matches(sheetRule?.selector ?? "")).toBe(true);
  });

  it("covers the bottom drawer a plugin builds from its own copy of the component", () => {
    expect(vaulDrawer("bottom").matches(sheetRule?.selector ?? "")).toBe(true);
  });

  it("leaves a drawer that opens from the side alone", () => {
    expect(vaulDrawer("right").matches(sheetRule?.selector ?? "")).toBe(false);
  });
});
