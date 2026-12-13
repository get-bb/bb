// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { createStore, Provider } from "jotai";
import { act, cleanup, renderHook } from "@testing-library/react";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  composerRendererProviderAtom,
  useComposerReplacement,
  useNewThreadShellStyle,
} from "./composer-provider";
import { afterEach, expect, it, vi } from "vitest";
import {
  newThreadShellStyle,
  rememberNewThreadShell,
} from "./new-thread-shell";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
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
  rememberNewThreadShell(box, "first/editor");
  frame.mock.calls[0]![0]();
}

it("restores the footer-first gap only for the measured viewport and pointer", () => {
  const media = vi.fn().mockReturnValue({ matches: true });
  vi.stubGlobal("matchMedia", media);
  expect(newThreadShellStyle("first/editor")).toBeUndefined();
  measure(708, 120);
  expect(newThreadShellStyle("other/editor")).toBeUndefined();
  expect(newThreadShellStyle(null)).toBeUndefined();
  expect(newThreadShellStyle("first/editor")).toEqual({
    "--shell-bottom": "8px",
    "--shell-card": "120px",
    "--shell-footer": "44px",
    "--shell-gap": "8px",
    "--shell-inset": "4px",
  });
  media.mockReturnValue({ matches: false });
  expect(newThreadShellStyle("first/editor")).toBeUndefined();
});

it("ignores hidden boxes and clears the layout when the composer changes order", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  measure(692, 92);
  expect(newThreadShellStyle("first/editor")?.["--shell-gap"]).toBe("-8px");
  measure(0, 0);
  expect(newThreadShellStyle("first/editor")).toBeDefined();
  measure(520, 136);
  expect(newThreadShellStyle("first/editor")).toBeUndefined();
});

it.each(["missing", "switched"])(
  "discards the old shell when the provider is %s without measuring a new draft",
  (mode) => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    localStorage.setItem(
      "bb.composer-resolved.1",
      JSON.stringify("first/editor"),
    );
    measure(692, 92);
    expect(newThreadShellStyle("first/editor")).toBeDefined();
    if (mode === "switched")
      setPluginSlotRegistrations(
        "second",
        makePluginRegistrationSet({
          composers: [{ id: "editor", title: "Second", component: () => null }],
        }),
      );
    markPluginFrontendsSettled();
    const { result } = renderHook(useComposerReplacement);
    expect(result.current.kind).toBe(mode === "missing" ? "builtin" : "plugin");
    expect(newThreadShellStyle("first/editor")).toBeUndefined();
  },
);

it("reuses the automatic winner for an unchanged disabled pin, but not a new pin", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const store = createStore();
  store.set(composerRendererProviderAtom, "bb--composer/composer");
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(Provider, { store }, children);
  setPluginSlotRegistrations(
    "first",
    makePluginRegistrationSet({
      composers: [{ id: "editor", title: "First", component: () => null }],
    }),
  );
  markPluginFrontendsSettled();
  const loaded = renderHook(useComposerReplacement, { wrapper });
  expect(loaded.result.current.kind).toBe("plugin");
  measure(708, 120);
  loaded.unmount();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  const shell = renderHook(() => useNewThreadShellStyle(true), { wrapper });
  expect(shell.result.current?.["--shell-card"]).toBe("120px");
  act(() => store.set(composerRendererProviderAtom, "second/editor"));
  expect(shell.result.current).toBeUndefined();
});
