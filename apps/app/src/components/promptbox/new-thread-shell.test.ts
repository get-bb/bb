// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  newThreadShellStyle,
  rememberNewThreadShell,
} from "./new-thread-shell";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

function measure(cardTop: number, cardHeight: number) {
  const box = document.createElement("div");
  const footer = document.createElement("div");
  footer.dataset.newThreadFooter = "";
  footer.style.paddingLeft = "4px";
  const host = document.createElement("div");
  host.style.marginBottom = "8px";
  host.append(box, footer);
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, cardTop, 358, cardHeight),
  );
  vi.spyOn(footer, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 656, 358, 44),
  );
  const frame = vi.fn();
  vi.stubGlobal("requestAnimationFrame", frame);
  rememberNewThreadShell(box);
  frame.mock.calls[0]![0]();
}

it("restores the footer-first gap only for the measured viewport and pointer", () => {
  const media = vi.fn().mockReturnValue({ matches: true });
  vi.stubGlobal("matchMedia", media);
  expect(newThreadShellStyle()).toBeUndefined();
  measure(708, 120);
  expect(newThreadShellStyle()).toEqual({
    "--shell-bottom": "8px",
    "--shell-card": "120px",
    "--shell-footer": "44px",
    "--shell-gap": "8px",
    "--shell-inset": "4px",
  });
  media.mockReturnValue({ matches: false });
  expect(newThreadShellStyle()).toBeUndefined();
});

it("ignores hidden boxes and clears the layout when the composer changes order", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  measure(692, 92);
  expect(newThreadShellStyle()?.["--shell-gap"]).toBe("-8px");
  measure(0, 0);
  expect(newThreadShellStyle()).toBeDefined();
  measure(520, 136);
  expect(newThreadShellStyle()).toBeUndefined();
});
