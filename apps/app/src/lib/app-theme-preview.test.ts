// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultResolvedCodeTheme, type AppTheme } from "@bb/domain";
import { applyAppThemeCss, clearAppThemePreview } from "@/lib/themes";
import { createAppThemePreview } from "./app-theme-preview";
import { createDeferredPromise } from "@bb/test-helpers";

const resolveMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/sdk", () => ({
  sdk: { theme: { resolve: resolveMock } },
}));

const COMMITTED = ":root { --canvas: white; }";

function customTheme(themeId: string, customCss: string): AppTheme {
  return {
    themeId,
    customCss,
    faviconColor: "default",
    resolvedCodeTheme: defaultResolvedCodeTheme,
  };
}

function styleText(): string | null {
  return document.getElementById("bb-app-theme")?.textContent ?? null;
}

const makePreview = () =>
  createAppThemePreview(
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  clearAppThemePreview();
  applyAppThemeCss("");
  resolveMock.mockReset();
});

describe("createAppThemePreview", () => {
  it("previews a resolved theme and restores the committed one on clear", async () => {
    applyAppThemeCss(COMMITTED);
    resolveMock.mockResolvedValue(customTheme("mine", ".mine {}"));
    const preview = makePreview();

    preview.previewTheme("mine");
    await flush();
    expect(styleText()).toBe(".mine {}");
    expect(resolveMock).toHaveBeenCalledWith(
      expect.objectContaining({ themeId: "mine" }),
    );

    preview.previewTheme(null);
    expect(styleText()).toBe(COMMITTED);
  });

  it("ignores a resolution that lands after the pointer left", async () => {
    applyAppThemeCss(COMMITTED);
    const slow = createDeferredPromise<AppTheme>();
    resolveMock.mockReturnValue(slow.promise);
    const preview = makePreview();

    preview.previewTheme("slow");
    preview.previewTheme(null);
    slow.resolve(customTheme("slow", ".slow {}"));
    await flush();

    expect(styleText()).toBe(COMMITTED);
  });

  it("keeps the latest hovered theme when an earlier fetch resolves late", async () => {
    applyAppThemeCss(COMMITTED);
    const first = createDeferredPromise<AppTheme>();
    const second = createDeferredPromise<AppTheme>();
    resolveMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const preview = makePreview();

    preview.previewTheme("first");
    preview.previewTheme("second");
    second.resolve(customTheme("second", ".second {}"));
    await flush();
    first.resolve(customTheme("first", ".first {}"));
    await flush();

    expect(styleText()).toBe(".second {}");
  });

  it("serves repeat hovers from the query cache and retries after a failure", async () => {
    applyAppThemeCss(COMMITTED);
    resolveMock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(customTheme("mine", ".mine {}"));
    const preview = makePreview();

    preview.previewTheme("mine");
    await flush();
    expect(styleText()).toBe(COMMITTED);

    preview.previewTheme("mine");
    await flush();
    expect(styleText()).toBe(".mine {}");

    preview.previewTheme(null);
    preview.previewTheme("mine");
    await flush();
    expect(resolveMock).toHaveBeenCalledTimes(2);
    expect(styleText()).toBe(".mine {}");
  });

  it("prefetches palettes so the first hover applies from the query cache", async () => {
    applyAppThemeCss(COMMITTED);
    resolveMock.mockImplementation(({ themeId }: { themeId: string }) =>
      Promise.resolve(customTheme(themeId, `.${themeId} {}`)),
    );
    const preview = makePreview();

    preview.prefetchThemes(["one", "two"]);
    await flush();
    expect(resolveMock).toHaveBeenCalledTimes(2);

    preview.previewTheme("two");
    await flush();
    expect(styleText()).toBe(".two {}");
    expect(resolveMock).toHaveBeenCalledTimes(2);
  });
});
