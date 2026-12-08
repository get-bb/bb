// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultAppTheme } from "@bb/domain";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { AppearanceSettingsSection } from "./SettingsView";

afterEach(async () => {
  cleanup();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

function CompactViewport({ children }: { children: ReactNode }) {
  return (
    <CompactViewportOverrideProvider isCompactViewport>
      {children}
    </CompactViewportOverrideProvider>
  );
}

function renderSection({ compact = false } = {}) {
  const onAppearanceThemeChange = vi.fn();
  const onAppearanceThemePrefetch = vi.fn();
  const onAppearanceThemePreview = vi.fn();
  render(
    <AppearanceSettingsSection
      appearance={defaultAppTheme}
      appearanceDisabled={false}
      customThemes={["mine"]}
      pluginThemes={[
        {
          id: "plugin:pack:ocean",
          pluginId: "pack",
          name: "Ocean",
          description: null,
        },
      ]}
      faviconColor="default"
      onAppearanceThemeChange={onAppearanceThemeChange}
      onAppearanceThemePrefetch={onAppearanceThemePrefetch}
      onAppearanceThemePreview={onAppearanceThemePreview}
      onCreatePalette={vi.fn()}
      onFaviconColorChange={vi.fn()}
      onThemePreferenceChange={vi.fn()}
      themePreference="system"
    />,
    compact ? { wrapper: CompactViewport } : undefined,
  );
  return {
    onAppearanceThemeChange,
    onAppearanceThemePrefetch,
    onAppearanceThemePreview,
  };
}

async function openPaletteMenu() {
  fireEvent.pointerDown(screen.getByRole("button", { name: "Palette" }), {
    button: 0,
  });
  return screen.findByRole("menu");
}

describe("palette hover preview", () => {
  it("keeps the preview in place after selecting a palette so the commit does not flash", async () => {
    const { onAppearanceThemeChange, onAppearanceThemePreview } =
      renderSection();
    await openPaletteMenu();

    const item = screen.getByRole("menuitem", { name: /Nord/u });
    fireEvent.focus(item);
    onAppearanceThemePreview.mockClear();
    fireEvent.click(item);
    fireEvent.blur(item);

    expect(onAppearanceThemeChange).toHaveBeenCalledWith("nord");
    expect(onAppearanceThemePreview).not.toHaveBeenCalledWith(null);
  });
});
