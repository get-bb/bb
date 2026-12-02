// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLastKnownPreferenceStore } from "@/lib/ui-preferences/last-known-preference-store";

afterEach(() => {
  window.localStorage.clear();
  vi.resetModules();
});

describe("sidebar footer preferences", () => {
  it("start from the last known order and hidden items before preferences sync", async () => {
    createLastKnownPreferenceStore(
      "sidebar.footerOrder",
      "bb.ui-preference.sidebar.footerOrder",
    ).write(["plugin:remote/open", "builtin:mobile"]);
    createLastKnownPreferenceStore(
      "sidebar.hiddenFooterItems",
      "bb.ui-preference.sidebar.hiddenFooterItems",
    ).write(["builtin:report-bug"]);
    vi.resetModules();

    const { sidebarFooterHiddenAtom, sidebarFooterOrderAtom } =
      await import("./sidebarFooterPreferences");
    const store = createStore();
    expect(store.get(sidebarFooterOrderAtom)).toEqual([
      "plugin:remote/open",
      "builtin:mobile",
    ]);
    expect(store.get(sidebarFooterHiddenAtom)).toEqual(["builtin:report-bug"]);
  });
});
