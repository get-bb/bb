// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("shares a single input modality tracker across frontend evaluations", async () => {
  const page = document.implementation.createHTMLDocument();
  vi.stubGlobal("document", page);
  const addEventListener = vi.spyOn(page, "addEventListener");

  const first = await import("./overlay-trigger");
  expect(first.isLastInputKeyboard()).toBe(false);
  page.dispatchEvent(new KeyboardEvent("keydown"));
  expect(first.isLastInputKeyboard()).toBe(true);

  vi.resetModules();
  const next = await import("./overlay-trigger");
  expect(next).not.toBe(first);

  const installs = addEventListener.mock.calls.filter(
    ([type]) => type === "keydown" || type === "pointerdown",
  );
  expect(installs.map(([type]) => type).sort()).toEqual([
    "keydown",
    "pointerdown",
  ]);
  expect(
    installs.every(([, , options]) =>
      typeof options === "boolean" ? options : options?.capture,
    ),
  ).toBe(true);

  expect(next.isLastInputKeyboard()).toBe(true);
  page.dispatchEvent(new Event("pointerdown"));
  expect(first.isLastInputKeyboard()).toBe(false);
  expect(next.isLastInputKeyboard()).toBe(false);
  page.dispatchEvent(new KeyboardEvent("keydown"));
  expect(first.isLastInputKeyboard()).toBe(true);
  expect(next.isLastInputKeyboard()).toBe(true);
});
