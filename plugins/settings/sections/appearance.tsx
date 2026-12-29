import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  builtInThemes,
  defaultAppTheme,
  FAVICON_COLOR_VALUES,
  type AppTheme,
  type AppThemeSelection,
  type FaviconColorPreference,
  type PluginThemeMeta,
} from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import {
  SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS,
  SETTINGS_DROPDOWN_CONTENT_CLASS,
} from "@bb/shared-ui/settings-dropdown";
import { Switch } from "@bb/shared-ui/switch";
import { Composer, Theme } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import { showErrorToast } from "@get-bb/plugin/ui";
import { useSystemConfig } from "../shared/config";
import {
  PluginChoiceRows,
  PluginChoiceSection,
} from "../shared/plugin-choices";
import { SidebarFooterSettings } from "./sidebar-footer";

type ThemePreference = "light" | "dark" | "system";

interface ThemePreferenceOption {
  label: string;
  value: ThemePreference;
}

interface FaviconColorOption {
  label: string;
  value: FaviconColorPreference;
}

interface FaviconColorSettingsControlProps {
  disabled: boolean;
  faviconColor: FaviconColorPreference;
  faviconUrl: string;
  onFaviconColorChange: (faviconColor: FaviconColorPreference) => void;
}

interface ThemeSettingsSectionProps {
  appearance: AppTheme;
  appearanceDisabled: boolean;
  customThemes: readonly string[];
  pluginThemes: readonly PluginThemeMeta[];
  faviconUrl: string;
  onAppearanceThemeChange: (themeId: string) => void;
  onAppearanceThemePrefetch: (themeIds: readonly string[]) => void;
  onAppearanceThemePreview: (themeId: string | null) => void;
  onCreatePalette: () => void;
  onFaviconColorChange: (faviconColor: FaviconColorPreference) => void;
  onThemePreferenceChange: (themePreference: ThemePreference) => void;
  themePreference: ThemePreference;
}

function appPaletteLabel(
  appearance: AppTheme,
  pluginThemes: readonly PluginThemeMeta[],
): string {
  const meta = builtInThemes.find((entry) => entry.id === appearance.themeId);
  return (
    meta?.name ??
    pluginThemes.find((entry) => entry.id === appearance.themeId)?.name ??
    appearance.themeId
  );
}

const THEME_PREFERENCE_OPTIONS: ReadonlyArray<ThemePreferenceOption> = [
  { label: "System", value: "system" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
];

const THEME_PREFERENCE_LABELS: Record<ThemePreference, string> = {
  dark: "Dark",
  light: "Light",
  system: "System",
};

const FAVICON_COLOR_OPTIONS: ReadonlyArray<FaviconColorOption> = [
  { label: "Default", value: "default" },
  { label: "Red", value: "red" },
  { label: "Orange", value: "orange" },
  { label: "Yellow", value: "yellow" },
  { label: "Green", value: "green" },
  { label: "Teal", value: "teal" },
  { label: "Blue", value: "blue" },
  { label: "Purple", value: "purple" },
  { label: "Pink", value: "pink" },
];

const FAVICON_COLOR_LABELS: Record<FaviconColorPreference, string> = {
  blue: "Blue",
  default: "Default",
  green: "Green",
  orange: "Orange",
  pink: "Pink",
  purple: "Purple",
  red: "Red",
  teal: "Teal",
  yellow: "Yellow",
};

const CREATE_CUSTOM_PALETTE_PROMPT =
  "Create a custom bb palette. First run `bb theme dir` to find the custom theme directory. Ask me for the palette name and visual direction, then create `<theme-dir>/<name>/theme.css` with light and dark theme variables compatible with bb's theme tokens.";

const PALETTE_SETTING_DESCRIPTION =
  "Palettes change bb's colors, including syntax colors in diffs and file previews. Choose a built-in palette or create one from a prompt.";

interface PaletteMenuItemProps {
  active: boolean;
  children: ReactNode;
  onPreview: (themeId: string | null) => void;
  onSelect: (themeId: string) => void;
  themeId: string;
}

function PaletteMenuItem({
  active,
  children,
  onPreview,
  onSelect,
  themeId,
}: PaletteMenuItemProps) {
  return (
    <DropdownMenuItem
      onFocus={() => onPreview(themeId)}
      onBlur={() => onPreview(null)}
      onSelect={() => onSelect(themeId)}
    >
      {children}
      <Icon
        name="Check"
        className={cn(
          "ml-auto",
          !active && "opacity-0",
          COARSE_POINTER_ICON_SIZE_CLASS,
        )}
      />
    </DropdownMenuItem>
  );
}

function FaviconColorPreview({
  faviconUrl,
  value,
}: {
  faviconUrl: string;
  value: FaviconColorPreference;
}) {
  return (
    <span
      aria-hidden
      className={cn("size-4 shrink-0", value === "default" && "bg-foreground")}
      style={{
        mask: `url("${faviconUrl}") center / contain no-repeat`,
        ...(value === "default"
          ? undefined
          : { backgroundColor: FAVICON_COLOR_VALUES[value] }),
      }}
    />
  );
}

function FaviconColorSettingsControl({
  disabled,
  faviconColor,
  faviconUrl,
  onFaviconColorChange,
}: FaviconColorSettingsControlProps) {
  return (
    <SettingsWithControl
      label="Favicon color"
      description="Tint browser tabs to tell instances apart."
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS}
            aria-label="Favicon color"
            disabled={disabled}
          >
            <span className="flex min-w-0 items-center gap-2">
              <FaviconColorPreview
                faviconUrl={faviconUrl}
                value={faviconColor}
              />
              <span className="min-w-0 truncate">
                {FAVICON_COLOR_LABELS[faviconColor]}
              </span>
            </span>
            <Icon
              name="ChevronDown"
              className="size-3.5 text-muted-foreground"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className={SETTINGS_DROPDOWN_CONTENT_CLASS}
        >
          {FAVICON_COLOR_OPTIONS.map((option) => (
            <DropdownMenuItem
              key={option.value}
              onSelect={() => onFaviconColorChange(option.value)}
            >
              <FaviconColorPreview
                faviconUrl={faviconUrl}
                value={option.value}
              />
              {option.label}
              <Icon
                name="Check"
                className={cn(
                  "ml-auto",
                  faviconColor !== option.value && "opacity-0",
                  COARSE_POINTER_ICON_SIZE_CLASS,
                )}
              />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsWithControl>
  );
}

export function ThemeSettingsSection({
  appearance,
  appearanceDisabled,
  customThemes,
  pluginThemes,
  faviconUrl,
  onAppearanceThemeChange,
  onAppearanceThemePrefetch,
  onAppearanceThemePreview,
  onFaviconColorChange,
  onCreatePalette,
  onThemePreferenceChange,
  themePreference,
}: ThemeSettingsSectionProps) {
  const paletteSelectedRef = useRef(false);
  const previewPalette = (themeId: string | null) => {
    if (themeId === null && paletteSelectedRef.current) return;
    onAppearanceThemePreview(themeId);
  };
  const selectPalette = (themeId: string) => {
    paletteSelectedRef.current = true;
    onAppearanceThemeChange(themeId);
  };
  return (
    <SettingsSection title="Theme">
      <div className="space-y-5">
        <SettingsWithControl label="Theme">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className={SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS}
                aria-label="Theme"
              >
                {THEME_PREFERENCE_LABELS[themePreference]}
                <Icon
                  name="ChevronDown"
                  className="size-3.5 text-muted-foreground"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className={SETTINGS_DROPDOWN_CONTENT_CLASS}
            >
              {THEME_PREFERENCE_OPTIONS.map((option) => (
                <DropdownMenuItem
                  key={option.value}
                  onSelect={() => onThemePreferenceChange(option.value)}
                >
                  {option.label}
                  <Icon
                    name="Check"
                    className={cn(
                      "ml-auto",
                      themePreference !== option.value && "opacity-0",
                      COARSE_POINTER_ICON_SIZE_CLASS,
                    )}
                  />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </SettingsWithControl>

        <SettingsWithControl
          label="Palette"
          description={PALETTE_SETTING_DESCRIPTION}
        >
          <DropdownMenu
            onOpenChange={(open) => {
              if (open) {
                paletteSelectedRef.current = false;
                onAppearanceThemePrefetch([
                  ...builtInThemes.map((entry) => entry.id),
                  ...customThemes,
                  ...pluginThemes.map((theme) => theme.id),
                ]);
                return;
              }
              previewPalette(null);
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className={SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS}
                aria-label="Palette"
                disabled={appearanceDisabled}
              >
                <span className="min-w-0 truncate">
                  {appPaletteLabel(appearance, pluginThemes)}
                </span>
                <Icon
                  name="ChevronDown"
                  className="size-3.5 text-muted-foreground"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className={SETTINGS_DROPDOWN_CONTENT_CLASS}
            >
              {builtInThemes.map((entry) => (
                <PaletteMenuItem
                  key={entry.id}
                  themeId={entry.id}
                  active={appearance.themeId === entry.id}
                  onPreview={previewPalette}
                  onSelect={selectPalette}
                >
                  {entry.name}
                </PaletteMenuItem>
              ))}
              {customThemes.map((name) => (
                <PaletteMenuItem
                  key={`custom:${name}`}
                  themeId={name}
                  active={appearance.themeId === name}
                  onPreview={previewPalette}
                  onSelect={selectPalette}
                >
                  {name}
                </PaletteMenuItem>
              ))}
              {pluginThemes.map((theme) => (
                <PaletteMenuItem
                  key={theme.id}
                  themeId={theme.id}
                  active={appearance.themeId === theme.id}
                  onPreview={previewPalette}
                  onSelect={selectPalette}
                >
                  {theme.name}
                  <span className="text-muted-foreground">
                    ({theme.pluginId})
                  </span>
                </PaletteMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onCreatePalette}>
                <Icon name="Plus" className={COARSE_POINTER_ICON_SIZE_CLASS} />
                Create
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SettingsWithControl>

        <FaviconColorSettingsControl
          disabled={appearanceDisabled}
          faviconColor={appearance.faviconColor}
          faviconUrl={faviconUrl}
          onFaviconColorChange={onFaviconColorChange}
        />
      </div>
    </SettingsSection>
  );
}

const SPLIT_DIMMING_SETTING_LABEL = "Fade inactive splits";

function SplitDimmingSetting() {
  const { dimInactiveSplits } = useService(LocalSettings);
  return (
    <SettingsWithControl
      label={SPLIT_DIMMING_SETTING_LABEL}
      description="Fade out splits that do not have focus."
    >
      <Switch
        checked={useObserve(dimInactiveSplits.observe()).data}
        onCheckedChange={dimInactiveSplits.set}
        aria-label={SPLIT_DIMMING_SETTING_LABEL}
      />
    </SettingsWithControl>
  );
}

function useSaveAppearance() {
  const theme = useService(Theme);
  const [saving, setSaving] = useState(false);
  const save = (selection: AppThemeSelection, onError?: () => void) => {
    setSaving(true);
    theme
      .set(selection)
      .catch((error: unknown) => {
        showErrorToast({
          error,
          fallbackMessage: "Failed to update appearance.",
        });
        onError?.();
      })
      .finally(() => setSaving(false));
  };
  return { save, saving };
}

export default function AppearanceSettings() {
  const { colorScheme, faviconUrl, isMember, palettePreview } =
    useService(LocalSettings);
  const composer = useService(Composer);
  const config = useSystemConfig();
  const appearance = config?.appearance ?? defaultAppTheme;
  const { save, saving } = useSaveAppearance();
  const memberIsLooking = useObserve(isMember.observe()).data;
  useEffect(() => () => palettePreview.show(null), [palettePreview]);
  return (
    <>
      <ThemeSettingsSection
        appearance={appearance}
        appearanceDisabled={memberIsLooking || config === null || saving}
        customThemes={config?.customThemes ?? []}
        pluginThemes={config?.pluginThemes ?? []}
        faviconUrl={faviconUrl}
        themePreference={useObserve(colorScheme.observe()).data}
        onAppearanceThemeChange={(themeId) =>
          save({ themeId, faviconColor: appearance.faviconColor }, () =>
            palettePreview.show(null),
          )
        }
        onAppearanceThemePrefetch={palettePreview.prepare}
        onAppearanceThemePreview={palettePreview.show}
        onCreatePalette={() =>
          composer.open({
            focusPrompt: true,
            initialPrompt: CREATE_CUSTOM_PALETTE_PROMPT,
          })
        }
        onFaviconColorChange={(faviconColor) =>
          save({ themeId: appearance.themeId, faviconColor })
        }
        onThemePreferenceChange={colorScheme.set}
      />
      <SettingsSection title="Interface">
        <div className="space-y-5">
          <SplitDimmingSetting />
          <PluginChoiceRows group="interface" />
          <SidebarFooterSettings />
        </div>
      </SettingsSection>
      <PluginChoiceSection
        group="markdown"
        title="Markdown"
        description="Choose how code blocks and directives are rendered in Markdown."
      />
    </>
  );
}
