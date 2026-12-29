import { useState } from "react";
import { defaultAppTheme, type PluginThemeMeta } from "@bb/domain";
import { ThemeSettingsSection } from "./appearance";

export default { title: "plugins/Settings/Appearance" };

const themePack: PluginThemeMeta[] = Array.from(
  { length: 180 },
  (_, index) => ({
    id: `plugin:theme-pack:palette-${index + 1}`,
    pluginId: "theme-pack",
    name: `Palette ${index + 1}`,
    description: null,
  }),
);

function Theme({ disabled = false }: { disabled?: boolean }) {
  const [appearance, setAppearance] = useState({
    ...defaultAppTheme,
    faviconColor: "red" as typeof defaultAppTheme.faviconColor,
  });
  const [themePreference, setThemePreference] = useState<
    "light" | "dark" | "system"
  >("system");
  return (
    <div className="mx-auto max-w-3xl p-6">
      <ThemeSettingsSection
        appearance={appearance}
        appearanceDisabled={disabled}
        customThemes={["Monochrome Lab", "Low Contrast"]}
        pluginThemes={themePack}
        faviconUrl="/favicon-32x32-dev.png"
        onAppearanceThemeChange={(themeId) =>
          setAppearance((current) => ({ ...current, themeId }))
        }
        onAppearanceThemePrefetch={() => {}}
        onAppearanceThemePreview={() => {}}
        onCreatePalette={() => {}}
        onFaviconColorChange={(faviconColor) =>
          setAppearance((current) => ({ ...current, faviconColor }))
        }
        onThemePreferenceChange={setThemePreference}
        themePreference={themePreference}
      />
    </div>
  );
}

export const Owner = () => <Theme />;
export const Member = () => <Theme disabled />;
