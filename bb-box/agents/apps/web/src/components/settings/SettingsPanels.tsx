import { Button } from "@astryxdesign/core/Button";
import { serves } from "~/served";
import { NOT_AVAILABLE_YET } from "@bb-box/agents-client/page";
import { SettingsNote } from "../agents/AgentsSettingsPage";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Slider } from "@astryxdesign/core/Slider";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { NotificationSettings } from "./NotificationSettings";
import { ArchiveIcon, ArchiveX } from "~/lib/icons";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type ScopedThreadRef } from "@bb-box/agents-shared/types";
import { scopeThreadRef } from "~/model/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import type { ResponseStreaming } from "@bb-box/agents-protocol";
import { DEFAULT_UNIFIED_SETTINGS } from "../../hooks/useSettings";
import {
  type ChatWidth,
  type DiffLayout,
  MAX_APPEARANCE_CONTRAST,
  MAX_CODE_FONT_SIZE,
  MAX_INTERFACE_FONT_SIZE,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MAX_PROMPT_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_APPEARANCE_CONTRAST,
  MIN_INTERFACE_FONT_SIZE,
  MIN_PANEL_ANIMATION_DURATION_MS,
  MIN_PROMPT_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  type ChatBackdrop,
} from "@bb-box/agents-shared/types/settings";
import * as Schema from "effect/Schema";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import {
  readAppearanceModePreference,
  readThemeHalves,
  readThemePreference,
  useTheme,
} from "../../hooks/useTheme";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { ProjectDefaultsSettings } from "./ProjectDefaultsSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { ensureLocalApi, readLocalApi } from "../../localApi";
import { cn, isMacPlatform } from "../../lib/utils";
import { useArchivedThreads } from "../../lib/archivedThreadsState";
import { RelativeTime } from "../RelativeTime";
import {
  DEFAULT_CODE_FONT_STACK,
  DEFAULT_SANS_FONT_STACK,
  isFontFamilyAvailable,
  isMonospaceFamily,
  resolveDefaultFamilyLabel,
  resolveTerminalFontPreference,
  resolveTerminalFontSizePreference,
  TYPOGRAPHY_ADVANCED_STORAGE_KEY,
} from "../../appearanceFonts";
import {
  CodeFontPreview,
  PromptFontPreview,
  TerminalFontPreview,
} from "./SettingsFontPreviews";
import {
  discoverInstalledFonts,
  FontFamilyPicker,
  useFontEnumeration,
} from "./FontFamilyPicker";
import { stackedThreadToast, toastManager } from "~/toasts";
import { ThemeLibrary } from "./ThemeSettings";
import {
  getChangedBrowserSettingLabels,
  getChangedTypographySettingLabels,
} from "./SettingsPanels.logic";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTarget,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useSidebarLines } from "../../hooks/useSidebarLines"; // agents
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";

const RESPONSE_STREAMING_MODE_LABELS: Record<ResponseStreaming, string> = {
  turn: "Wait for the full response",
  paragraph: "Show finished paragraphs",
};
/** What the closed select says: short enough for the settings column's one width. */
const RESPONSE_STREAMING_MODE_VALUES: Record<ResponseStreaming, string> = {
  turn: "Full response",
  paragraph: "Finished paragraphs",
};

const RESPONSE_STREAMING_MODE_DESCRIPTIONS: Record<ResponseStreaming, string> =
  {
    turn: "Text appears once the agent finishes its turn.",
    paragraph:
      "Each paragraph or code block appears as soon as it is complete.",
  };

const TIMESTAMP_FORMAT_LABELS = {
  locale: "System default",
  "12-hour": "12-hour",
  "24-hour": "24-hour",
} as const;

const CHAT_BACKDROP_OPTIONS: Array<{ value: ChatBackdrop; label: string }> = [
  { value: "threads", label: "Threads" },
  { value: "mesh", label: "Mesh gradient" },
  { value: "aurora", label: "Aurora" },
  { value: "smoke", label: "Smoke" },
  { value: "contours", label: "Contours" },
  { value: "none", label: "None" },
];

const CHAT_WIDTH_LABELS: Record<ChatWidth, string> = {
  comfortable: "Comfortable",
  wide: "Wide",
  full: "Full",
};

const DIFF_LAYOUT_LABELS: Record<DiffLayout, string> = {
  stacked: "Stacked",
  split: "Split",
};

function DiffSchemeSwatch({ scheme }: { scheme: "red-green" | "blue-orange" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 gap-1",
        scheme === "blue-orange" && "flex-row-reverse",
      )}
    >
      <span className="size-2 rounded-full bg-diff-deletion" />
      <span className="size-2 rounded-full bg-diff-addition" />
    </span>
  );
}

export function useSettingsRestore(onRestored?: () => void) {
  const {
    theme,
    setTheme,
    followSystem,
    setFollowSystem,
    setThemeHalf,
    clearThemeHalves,
    themeHalves,
  } = useTheme();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  const changedSettingLabels = [
    ...(theme !== "system" ? ["Theme"] : []),
    ...(!followSystem ? ["Follow system"] : []),
    ...(themeHalves !== null ? ["Theme mix"] : []),
    ...(settings.appearanceContrast !==
    DEFAULT_UNIFIED_SETTINGS.appearanceContrast
      ? ["Contrast"]
      : []),
    ...(settings.diffColorScheme !== DEFAULT_UNIFIED_SETTINGS.diffColorScheme
      ? ["Diff colors"]
      : []),
    ...(settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth
      ? ["Chat width"]
      : []),
    ...(settings.mathRenderingEnabled !==
    DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled
      ? ["Render math"]
      : []),
    ...(settings.chatBackdrop !== DEFAULT_UNIFIED_SETTINGS.chatBackdrop
      ? ["Chat backdrop"]
      : []),
    ...(settings.panelAnimationDurationMs !==
    DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs
      ? ["Panel animations"]
      : []),
    ...(settings.environmentIdentificationMode !==
    DEFAULT_UNIFIED_SETTINGS.environmentIdentificationMode
      ? ["Environment identification"]
      : []),
    ...(settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat
      ? ["Time format"]
      : []),
    ...(settings.notificationMode !== DEFAULT_UNIFIED_SETTINGS.notificationMode
      ? ["Thread notifications"]
      : []),
    ...(settings.inAppNotificationsEnabled !==
    DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled
      ? ["In-app notifications"]
      : []),
    ...(settings.sidebarThreadPreviewCount !==
    DEFAULT_UNIFIED_SETTINGS.sidebarThreadPreviewCount
      ? ["Visible threads"]
      : []),
    ...(settings.sidebarProjectGroupingMode !==
    DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode
      ? ["Project Grouping"]
      : []),
    ...(settings.sidebarProjectSortOrder !==
    DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder
      ? ["Project order"]
      : []),
    ...(settings.wordWrap !== DEFAULT_UNIFIED_SETTINGS.wordWrap
      ? ["Word wrap"]
      : []),
    ...(settings.persistComposerContextStrip !==
    DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip
      ? ["Composer context"]
      : []),
    ...getChangedTypographySettingLabels(settings),
    ...(settings.diffFilesCollapsed !==
    DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed
      ? ["Default diff file state"]
      : []),
    ...(settings.diffIgnoreWhitespace !==
    DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace
      ? ["Diff whitespace changes"]
      : []),
    ...(settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout
      ? ["Diff layout"]
      : []),
    ...(settings.proactivePanelsEnabled !==
    DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled
      ? ["Proactive panels"]
      : []),
    ...(settings.showSkillsInSlashMenu !==
    DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu
      ? ["Show skills in slash menu"]
      : []),
    ...(settings.composerCollapseOnScroll !==
    DEFAULT_UNIFIED_SETTINGS.composerCollapseOnScroll
      ? ["Collapse composer on scroll"]
      : []),
    ...(settings.composerRichTextEnabled !==
    DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled
      ? ["Rich text composer"]
      : []),
    ...(settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut
      ? ["Send shortcut"]
      : []),
    ...(settings.followUp !== DEFAULT_UNIFIED_SETTINGS.followUp
      ? ["Follow-up behaviour"]
      : []),
    ...(settings.contextWindowMeterEnabled !==
    DEFAULT_UNIFIED_SETTINGS.contextWindowMeterEnabled
      ? ["Context window indicator"]
      : []),
    ...(settings.responseStreaming !==
    DEFAULT_UNIFIED_SETTINGS.responseStreaming
      ? ["Response streaming"]
      : []),
    ...(settings.confirmThreadUnpin !==
    DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin
      ? ["Unpin confirmation"]
      : []),
    ...(settings.confirmThreadArchive !==
    DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive
      ? ["Archive confirmation"]
      : []),
    ...(settings.confirmThreadDelete !==
    DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete
      ? ["Delete confirmation"]
      : []),
    ...(settings.confirmQuit !== DEFAULT_UNIFIED_SETTINGS.confirmQuit
      ? ["Quit shortcut"]
      : []),
    ...getChangedBrowserSettingLabels(settings),
  ];

  const restoreDefaults = async () => {
    if (changedSettingLabels.length === 0) return;
    const api = readLocalApi();
    const confirmed = await (api ?? ensureLocalApi()).dialogs.confirm(
      [
        "Restore default settings?",
        `This will reset: ${changedSettingLabels.join(", ")}.`,
      ].join("\n"),
      { variant: "destructive" },
    );
    if (!confirmed) return;

    // Only touch the theme keys that are actually dirty, so a theme-storage
    // failure cannot block restoring unrelated settings. Preferences are
    // re-read after the confirmation dialog: they may have changed (another
    // tab, an OS flip) while it was open, and rollback must restore the live
    // values rather than the ones captured at render time.
    let previousTheme = theme;
    try {
      previousTheme = readThemePreference();
    } catch {}
    const liveHalves = readThemeHalves();
    const needsThemeReset = previousTheme !== "system";
    const needsMixReset = liveHalves !== null;
    const needsFollowSystemReset =
      readAppearanceModePreference(previousTheme) !== "system";
    const notifyThemeRestoreFailure = () => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Couldn’t restore theme settings",
          description: "Try again.",
        }),
      );
    };
    // Rollback restores the base preference first (which clears any mix) and
    // then re-applies the captured mix on top, so no failure path can leave
    // the pair of keys half-restored.
    const previousHalves = liveHalves;
    const rollbackThemeState = () => {
      if (needsThemeReset) setTheme(previousTheme);
      if (previousHalves?.light) setThemeHalf("light", previousHalves.light);
      if (previousHalves?.dark) setThemeHalf("dark", previousHalves.dark);
    };
    if (needsThemeReset && !setTheme("system")) {
      notifyThemeRestoreFailure();
      return;
    }
    if (needsMixReset && !clearThemeHalves()) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    if (needsFollowSystemReset && !setFollowSystem(true)) {
      rollbackThemeState();
      notifyThemeRestoreFailure();
      return;
    }
    updateSettings({
      appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
      diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme,
      chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,
      mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
      timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
      notificationMode: DEFAULT_UNIFIED_SETTINGS.notificationMode,
      inAppNotificationsEnabled:
        DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled,
      wordWrap: DEFAULT_UNIFIED_SETTINGS.wordWrap,
      persistComposerContextStrip:
        DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
      diffFilesCollapsed: DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
      diffIgnoreWhitespace: DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
      diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout,
      proactivePanelsEnabled: DEFAULT_UNIFIED_SETTINGS.proactivePanelsEnabled,
      showSkillsInSlashMenu: DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
      composerCollapseOnScroll:
        DEFAULT_UNIFIED_SETTINGS.composerCollapseOnScroll,
      composerRichTextEnabled: DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
      sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut,
      followUp: DEFAULT_UNIFIED_SETTINGS.followUp,
      contextWindowMeterEnabled:
        DEFAULT_UNIFIED_SETTINGS.contextWindowMeterEnabled,
      environmentIdentificationMode:
        DEFAULT_UNIFIED_SETTINGS.environmentIdentificationMode,
      chatBackdrop: DEFAULT_UNIFIED_SETTINGS.chatBackdrop,
      panelAnimationDurationMs:
        DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
      sidebarThreadPreviewCount:
        DEFAULT_UNIFIED_SETTINGS.sidebarThreadPreviewCount,
      sidebarProjectGroupingMode:
        DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
      sidebarProjectSortOrder: DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder,
      responseStreaming: DEFAULT_UNIFIED_SETTINGS.responseStreaming,
      confirmThreadArchive: DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
      confirmThreadDelete: DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
      confirmThreadUnpin: DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
      confirmQuit: DEFAULT_UNIFIED_SETTINGS.confirmQuit,
      fontFamilySans: DEFAULT_UNIFIED_SETTINGS.fontFamilySans,
      fontFamilyComposer: DEFAULT_UNIFIED_SETTINGS.fontFamilyComposer,
      fontFamilyCode: DEFAULT_UNIFIED_SETTINGS.fontFamilyCode,
      fontFamilyTerminal: DEFAULT_UNIFIED_SETTINGS.fontFamilyTerminal,
      fontSizeInterface: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
      fontSizePrompt: DEFAULT_UNIFIED_SETTINGS.fontSizePrompt,
      fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode,
      fontSizeTerminal: DEFAULT_UNIFIED_SETTINGS.fontSizeTerminal,
      browserDefaultViewport: DEFAULT_UNIFIED_SETTINGS.browserDefaultViewport,
      browserDefaultZoomFactor:
        DEFAULT_UNIFIED_SETTINGS.browserDefaultZoomFactor,
      browserDefaultAppearance:
        DEFAULT_UNIFIED_SETTINGS.browserDefaultAppearance,
      browserRecordingFrameRate:
        DEFAULT_UNIFIED_SETTINGS.browserRecordingFrameRate,
      browserRecordingShowKeyPresses:
        DEFAULT_UNIFIED_SETTINGS.browserRecordingShowKeyPresses,
      browserRecordingShowMousePresses:
        DEFAULT_UNIFIED_SETTINGS.browserRecordingShowMousePresses,
      browserLinkTarget: DEFAULT_UNIFIED_SETTINGS.browserLinkTarget,
      browserSearchEngine: DEFAULT_UNIFIED_SETTINGS.browserSearchEngine,
      browserCustomSearchUrl: DEFAULT_UNIFIED_SETTINGS.browserCustomSearchUrl,
      browserAutoShowFloatingPreview:
        DEFAULT_UNIFIED_SETTINGS.browserAutoShowFloatingPreview,
      pullRequestLinksOpenInApp:
        DEFAULT_UNIFIED_SETTINGS.pullRequestLinksOpenInApp,
    });
    onRestored?.();
  };

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}

export function AppearanceSettingsPanel() {
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const customThemes = useCustomThemes();
  const [isImportThemeOpen, setIsImportThemeOpen] = useState(false);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsPageContainer
      title="Appearance"
      description="Themes, colors, type and motion."
    >
      <SettingsSection
        id="appearance"
        title="Colors & themes"
        variant="plain"
        hideTitle
      >
        <div id={searchableSetting("theme").id}>
          <ThemeLibrary
            appearanceMode={appearanceMode}
            customThemes={customThemes}
            initialAppearance={resolvedTheme}
            refreshTheme={refreshTheme}
            isImportOpen={isImportThemeOpen}
            setAppearanceMode={setAppearanceMode}
            setTheme={setTheme}
            setThemeHalf={setThemeHalf}
            theme={theme}
            themeHalves={themeHalves}
            onImportOpenChange={setIsImportThemeOpen}
          />
        </div>
      </SettingsSection>

      <SettingsSection id="appearance-interface" title="Interface">
        <SettingsRow
          {...searchableSetting("setting-appearance-contrast")}
          description="Adjust the contrast of colors and borders across the interface."
          resetAction={
            settings.appearanceContrast !==
            DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
              <SettingResetButton
                label="contrast"
                onClick={() =>
                  updateSettings({
                    appearanceContrast:
                      DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                  })
                }
              />
            ) : null
          }
          control={
            <Slider
              label="Contrast"
              isLabelHidden
              width={208}
              min={MIN_APPEARANCE_CONTRAST}
              max={MAX_APPEARANCE_CONTRAST}
              step={5}
              value={settings.appearanceContrast}
              valueDisplay="text"
              formatValue={(value) => `${value}%`}
              onChange={(appearanceContrast: number) =>
                updateSettings({ appearanceContrast })
              }
            />
          }
        />

        <SettingsRow
          {...searchableSetting("diff-color-scheme")}
          description="Choose colors for additions and deletions, including change counts."
          resetAction={
            settings.diffColorScheme !==
            DEFAULT_UNIFIED_SETTINGS.diffColorScheme ? (
              <SettingResetButton
                label="diff colors"
                onClick={() =>
                  updateSettings({
                    diffColorScheme: DEFAULT_UNIFIED_SETTINGS.diffColorScheme,
                  })
                }
              />
            ) : null
          }
          control={
            <Selector
              presentation="adaptive"
              size="sm"
              label="Diff colors"
              isLabelHidden
              value={settings.diffColorScheme}
              options={[
                {
                  value: "red-green",
                  label: "Red & green",
                  icon: <DiffSchemeSwatch scheme="red-green" />,
                },
                {
                  value: "blue-orange",
                  label: "Blue & orange",
                  icon: <DiffSchemeSwatch scheme="blue-orange" />,
                },
              ]}
              onChange={(value) => {
                if (value === "red-green" || value === "blue-orange")
                  updateSettings({ diffColorScheme: value });
              }}
            />
          }
        />

        <SettingsRow
          {...searchableSetting("chat-width")}
          description="Set how wide messages and the composer can grow on large screens."
          resetAction={
            settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
              <SettingResetButton
                label="chat width"
                onClick={() =>
                  updateSettings({
                    chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              size="sm"
              label="Chat width"
              value={settings.chatWidth}
              onChange={(value) => {
                if (
                  value === "comfortable" ||
                  value === "wide" ||
                  value === "full"
                )
                  updateSettings({ chatWidth: value });
              }}
            >
              <SegmentedControlItem
                value="comfortable"
                label={CHAT_WIDTH_LABELS.comfortable}
              />
              <SegmentedControlItem
                value="wide"
                label={CHAT_WIDTH_LABELS.wide}
              />
              <SegmentedControlItem
                value="full"
                label={CHAT_WIDTH_LABELS.full}
              />
            </SegmentedControl>
          }
        />
        <SettingsRow
          {...searchableSetting("math-rendering")}
          description="Typeset LaTeX math, such as $x^2$ or \[x^2\], in messages and Markdown previews. The composer keeps TeX source editable."
          resetAction={
            settings.mathRenderingEnabled !==
            DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
              <SettingResetButton
                label="math rendering"
                onClick={() =>
                  updateSettings({
                    mathRenderingEnabled:
                      DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.mathRenderingEnabled}
              onChange={(checked) =>
                updateSettings({ mathRenderingEnabled: Boolean(checked) })
              }
              label="Render math"
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="motion" title="Motion">
        <SettingsRow
          {...searchableSetting("chat-backdrop")}
          description="Choose what moves behind a thread and the new thread page. It holds still if you ask your system for reduced motion."
          resetAction={
            settings.chatBackdrop !== DEFAULT_UNIFIED_SETTINGS.chatBackdrop ? (
              <SettingResetButton
                label="chat backdrop"
                onClick={() =>
                  updateSettings({
                    chatBackdrop: DEFAULT_UNIFIED_SETTINGS.chatBackdrop,
                  })
                }
              />
            ) : null
          }
          control={
            <Selector
              presentation="adaptive"
              size="sm"
              label="Chat backdrop"
              isLabelHidden
              value={settings.chatBackdrop}
              options={CHAT_BACKDROP_OPTIONS}
              onChange={(value) => {
                const chosen = CHAT_BACKDROP_OPTIONS.find(
                  (option) => option.value === value,
                );
                if (chosen) updateSettings({ chatBackdrop: chosen.value });
              }}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("panel-animations")}
          description="Set how fast panels open and close."
          control={
            <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
              <PanelAnimationsPreview
                durationMs={settings.panelAnimationDurationMs}
              />
              <Slider
                label="Panel animation duration"
                isLabelHidden
                min={MIN_PANEL_ANIMATION_DURATION_MS}
                max={MAX_PANEL_ANIMATION_DURATION_MS}
                step={25}
                value={settings.panelAnimationDurationMs}
                valueDisplay="text"
                formatValue={(value) => `${value} ms`}
                onChange={(panelAnimationDurationMs: number) =>
                  updateSettings({ panelAnimationDurationMs })
                }
              />
            </div>
          }
          resetAction={
            settings.panelAnimationDurationMs !==
            DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs ? (
              <SettingResetButton
                label="panel animations"
                onClick={() =>
                  updateSettings({
                    panelAnimationDurationMs:
                      DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
                  })
                }
              />
            ) : null
          }
        />
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}

function useFontDefaultFamilies() {
  const settings = useScopedSettings();
  const [defaults] = useState(() => ({
    sans:
      resolveDefaultFamilyLabel(DEFAULT_SANS_FONT_STACK) ?? "System default",
    code:
      resolveDefaultFamilyLabel(DEFAULT_CODE_FONT_STACK) ?? "System monospace",
  }));
  return {
    sans: defaults.sans,
    code: defaults.code,
    interfaceFamily: settings.fontFamilySans.trim() || defaults.sans,
  };
}

function InterfaceFontRow({ preview }: { preview?: ReactNode }) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const defaults = useFontDefaultFamilies();
  return (
    <FontFamilySettingsRow
      {...searchableSetting("interface-font")}
      description="Everything outside code blocks and the terminal."
      defaultFamily={defaults.sans}
      defaultValue={DEFAULT_UNIFIED_SETTINGS.fontFamilySans}
      value={settings.fontFamilySans}
      onValueChange={(fontFamilySans) => updateSettings({ fontFamilySans })}
      onReset={() =>
        updateSettings({
          fontFamilySans: DEFAULT_UNIFIED_SETTINGS.fontFamilySans,
          fontSizeInterface: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
        })
      }
      size={{
        label: "Interface font size",
        min: MIN_INTERFACE_FONT_SIZE,
        max: MAX_INTERFACE_FONT_SIZE,
        value: settings.fontSizeInterface,
        defaultValue: DEFAULT_UNIFIED_SETTINGS.fontSizeInterface,
        onChange: (fontSizeInterface) => updateSettings({ fontSizeInterface }),
      }}
      {...(preview !== undefined ? { preview } : {})}
    />
  );
}

function PromptFontRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const defaults = useFontDefaultFamilies();
  return (
    <FontFamilySettingsRow
      {...searchableSetting("prompt-font")}
      description="Only the box you write prompts in. Mono works well here."
      defaultFamily={defaults.interfaceFamily}
      defaultValue={DEFAULT_UNIFIED_SETTINGS.fontFamilyComposer}
      value={settings.fontFamilyComposer}
      onValueChange={(fontFamilyComposer) =>
        updateSettings({ fontFamilyComposer })
      }
      onReset={() =>
        updateSettings({
          fontFamilyComposer: DEFAULT_UNIFIED_SETTINGS.fontFamilyComposer,
          fontSizePrompt: DEFAULT_UNIFIED_SETTINGS.fontSizePrompt,
        })
      }
      size={{
        label: "Prompt font size",
        min: MIN_PROMPT_FONT_SIZE,
        max: MAX_PROMPT_FONT_SIZE,
        value: settings.fontSizePrompt,
        defaultValue: DEFAULT_UNIFIED_SETTINGS.fontSizePrompt,
        onChange: (fontSizePrompt) => updateSettings({ fontSizePrompt }),
      }}
      preview={<PromptFontPreview />}
    />
  );
}

function CodeFontRow({
  title,
  description = "Code blocks, diffs, and file previews.",
  preview,
}: {
  title?: string;
  description?: string;
  preview?: ReactNode;
}) {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const defaults = useFontDefaultFamilies();
  return (
    <FontFamilySettingsRow
      {...searchableSetting("code-font")}
      {...(title !== undefined ? { title } : {})}
      description={description}
      defaultFamily={defaults.code}
      defaultValue={DEFAULT_UNIFIED_SETTINGS.fontFamilyCode}
      value={settings.fontFamilyCode}
      onValueChange={(fontFamilyCode) => updateSettings({ fontFamilyCode })}
      onReset={() =>
        updateSettings({
          fontFamilyCode: DEFAULT_UNIFIED_SETTINGS.fontFamilyCode,
          fontSizeCode: DEFAULT_UNIFIED_SETTINGS.fontSizeCode,
        })
      }
      requireMonospace
      size={{
        label: "Code font size",
        min: MIN_CODE_FONT_SIZE,
        max: MAX_CODE_FONT_SIZE,
        value: settings.fontSizeCode,
        defaultValue: DEFAULT_UNIFIED_SETTINGS.fontSizeCode,
        onChange: (fontSizeCode) => updateSettings({ fontSizeCode }),
      }}
      preview={preview ?? <CodeFontPreview />}
    />
  );
}

function TerminalFontRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const defaults = useFontDefaultFamilies();
  return (
    <FontFamilySettingsRow
      {...searchableSetting("terminal-font")}
      description="Terminal output, independent from code blocks and diffs."
      defaultFamily={defaults.code}
      defaultValue={DEFAULT_UNIFIED_SETTINGS.fontFamilyTerminal}
      value={settings.fontFamilyTerminal}
      onValueChange={(fontFamilyTerminal) =>
        updateSettings({ fontFamilyTerminal })
      }
      onReset={() =>
        updateSettings({
          fontFamilyTerminal: DEFAULT_UNIFIED_SETTINGS.fontFamilyTerminal,
          fontSizeTerminal: DEFAULT_UNIFIED_SETTINGS.fontSizeTerminal,
        })
      }
      requireMonospace
      size={{
        label: "Terminal font size",
        min: MIN_TERMINAL_FONT_SIZE,
        max: MAX_TERMINAL_FONT_SIZE,
        value: settings.fontSizeTerminal,
        defaultValue: DEFAULT_UNIFIED_SETTINGS.fontSizeTerminal,
        onChange: (fontSizeTerminal) => updateSettings({ fontSizeTerminal }),
      }}
      preview={
        <TerminalFontPreview
          family={resolveTerminalFontPreference({
            advanced: true,
            code: settings.fontFamilyCode,
            terminal: settings.fontFamilyTerminal,
          })}
          size={settings.fontSizeTerminal}
        />
      }
    />
  );
}

function FontSmoothingRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  if (!isMacPlatform(navigator.platform)) return null;
  return (
    <SettingsRow
      {...searchableSetting("font-smoothing")}
      description="Use thinner grayscale text smoothing instead of the macOS default."
      resetAction={
        settings.fontSmoothing !== DEFAULT_UNIFIED_SETTINGS.fontSmoothing ? (
          <SettingResetButton
            label="font smoothing"
            onClick={() =>
              updateSettings({
                fontSmoothing: DEFAULT_UNIFIED_SETTINGS.fontSmoothing,
              })
            }
          />
        ) : null
      }
      control={
        <Switch
          size="sm"
          isLabelHidden
          value={settings.fontSmoothing}
          onChange={(checked) =>
            updateSettings({ fontSmoothing: Boolean(checked) })
          }
          label="Font smoothing"
        />
      }
    />
  );
}

function WordWrapRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("word-wrap")}
      description="Wrap long lines in code blocks, tables, diffs, and file previews by default."
      resetAction={
        settings.wordWrap !== DEFAULT_UNIFIED_SETTINGS.wordWrap ? (
          <SettingResetButton
            label="word wrapping"
            onClick={() =>
              updateSettings({ wordWrap: DEFAULT_UNIFIED_SETTINGS.wordWrap })
            }
          />
        ) : null
      }
      control={
        <Switch
          size="sm"
          isLabelHidden
          value={settings.wordWrap}
          onChange={(checked) => updateSettings({ wordWrap: Boolean(checked) })}
          label="Wrap code, tables, diffs, and file previews by default"
        />
      }
    />
  );
}

function FontSettingsGroup() {
  return (
    <>
      <InterfaceFontRow />
      <PromptFontRow />
      <CodeFontRow />
      <TerminalFontRow />
      <FontSmoothingRow />
    </>
  );
}

function SimpleFontRows() {
  const settings = useScopedSettings();
  return (
    <>
      <InterfaceFontRow preview={<PromptFontPreview />} />
      <CodeFontRow
        title="Monospace font"
        description="Code blocks, diffs, file previews, and the terminal."
        preview={
          <>
            <CodeFontPreview />
            <TerminalFontPreview
              family={resolveTerminalFontPreference({
                advanced: false,
                code: settings.fontFamilyCode,
                terminal: settings.fontFamilyTerminal,
              })}
              size={resolveTerminalFontSizePreference({
                advanced: false,
                code: settings.fontSizeCode,
                terminal: settings.fontSizeTerminal,
              })}
            />
          </>
        }
      />
    </>
  );
}

// Font smoothing only renders on macOS, so a search jump to it elsewhere
// must not flip the section - the target would never mount to be scrolled to.
const ADVANCED_TYPOGRAPHY_TARGET_IDS: ReadonlySet<string> = new Set([
  "prompt-font",
  "terminal-font",
  ...(typeof navigator !== "undefined" && isMacPlatform(navigator.platform)
    ? ["font-smoothing"]
    : []),
]);

function TypographySection() {
  const [advanced, setAdvanced] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const searchTargetId = useSettingsSearchTargetId();
  const lastExpandedTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      searchTargetId === null ||
      !ADVANCED_TYPOGRAPHY_TARGET_IDS.has(searchTargetId)
    )
      return;
    if (lastExpandedTargetRef.current === searchTargetId) return;
    lastExpandedTargetRef.current = searchTargetId;
    setAdvanced(true);
  }, [searchTargetId, setAdvanced]);
  return (
    <SettingsSection
      id="typography"
      title="Typography"
      headerAction={
        <Switch
          size="sm"
          label="Advanced"
          labelPosition="start"
          value={advanced}
          onChange={(checked) => setAdvanced(checked)}
        />
      }
    >
      {advanced ? <FontSettingsGroup /> : <SimpleFontRows />}
      <WordWrapRow />
    </SettingsSection>
  );
}

function FontFamilySettingsRow({
  id,
  title,
  description,
  defaultFamily,
  defaultValue,
  preview,
  value,
  onValueChange,
  onReset,
  requireMonospace = false,
  size,
}: {
  id?: string;
  title: string;
  description: string;
  defaultFamily: string;
  defaultValue: string;
  preview?: ReactNode;
  value: string;
  onValueChange: (value: string) => void;
  onReset: () => void;
  requireMonospace?: boolean;
  size: {
    label: string;
    min: number;
    max: number;
    value: number;
    defaultValue: number;
    onChange: (v: number) => void;
  };
}) {
  const trimmed = value.trim();
  const [draft, setDraft] = useState(value);
  const [draftSettled, setDraftSettled] = useState(true);
  // Each pending commit remembers the value it was typed against, so one that outlives
  // an external change (hydration, reset, picker selection) drops its stale draft.
  const commitTimerRef = useRef<{
    readonly id: number;
    readonly value: string;
  } | null>(null);
  const cancelPendingCommit = () => {
    if (commitTimerRef.current !== null)
      window.clearTimeout(commitTimerRef.current.id);
    commitTimerRef.current = null;
  };
  // Bumped on every external value change, so a pending commit typed before one never lands,
  // even if the value has since changed back to what it was typed against.
  const [adopted, setAdopted] = useState({ value, generation: 0 });
  if (adopted.value !== value) {
    setAdopted({ value, generation: adopted.generation + 1 });
    setDraft(value);
    setDraftSettled(true);
  }
  const readAdoptedGeneration = useEffectEvent(() => adopted.generation);
  useEffect(
    () => () => {
      if (commitTimerRef.current !== null)
        window.clearTimeout(commitTimerRef.current.id);
    },
    [],
  );
  const acceptsFamily = (candidate: string) =>
    isFontFamilyAvailable(candidate) &&
    (!requireMonospace || isMonospaceFamily(candidate));
  const commitDraft = (next: string) => {
    setDraftSettled(true);
    if (next.trim().length === 0 || acceptsFamily(next)) {
      onValueChange(next);
    }
  };
  const flushDraft = () => {
    const pending = commitTimerRef.current;
    cancelPendingCommit();
    if (pending !== null && pending.value === value) commitDraft(draft);
  };
  const draftTrimmed = draft.trim();
  const draftPending =
    draftSettled && draftTrimmed.length > 0 && draftTrimmed !== trimmed;
  const resetToDefault = () => {
    cancelPendingCommit();
    setDraft(defaultValue);
    setDraftSettled(true);
    onReset();
  };
  const resetAction =
    value !== defaultValue || size.value !== size.defaultValue ? (
      <SettingResetButton
        label={title.toLowerCase()}
        onClick={resetToDefault}
      />
    ) : null;
  const fontEnumeration = useFontEnumeration();
  const familyControl =
    fontEnumeration.status === "granted" ? (
      <FontFamilyPicker
        ariaLabel={`${title} family`}
        defaultFamily={defaultFamily}
        selectedFamily={trimmed}
        requireMonospace={requireMonospace}
        onSelect={onValueChange}
      />
    ) : (
      <TextInput
        size="sm"
        label={`${title} family`}
        isLabelHidden
        width="100%"
        {...(draftPending ? { status: { type: "warning" as const } } : {})}
        autoCapitalize="off"
        autoComplete="off"
        onFocus={() => discoverInstalledFonts()}
        onBlur={() => flushDraft()}
        onChange={(next) => {
          setDraft(next);
          setDraftSettled(false);
          cancelPendingCommit();
          const typedAgainst = value;
          const typedInGeneration = adopted.generation;
          commitTimerRef.current = {
            id: window.setTimeout(() => {
              commitTimerRef.current = null;
              if (readAdoptedGeneration() === typedInGeneration)
                commitDraft(next);
            }, 400),
            value: typedAgainst,
          };
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") flushDraft();
          if (event.key === "Escape") {
            // Discard uncommitted typing without closing the settings page,
            // which is what an unhandled Escape does.
            event.preventDefault();
            event.stopPropagation();
            cancelPendingCommit();
            setDraft(value);
            setDraftSettled(true);
          }
        }}
        placeholder={defaultFamily}
        hasSpellCheck={false}
        value={draft}
      />
    );
  const control = (
    <div className="flex w-full items-center gap-2 sm:w-auto">
      <div className="min-w-0 flex-1 sm:w-44 sm:flex-none">{familyControl}</div>
      <Selector
        presentation="adaptive"
        size="sm"
        label={size.label}
        isLabelHidden
        width={88}
        // agents: beside the family's input, this select keeps its own width (index.css).
        containerClassName="settings-own-width"
        value={String(size.value)}
        options={Array.from({ length: size.max - size.min + 1 }, (_, index) => {
          const px = size.min + index;
          return { value: String(px), label: `${px} px` };
        })}
        onChange={(next) => {
          const parsed = Number(next);
          if (
            Number.isInteger(parsed) &&
            parsed >= size.min &&
            parsed <= size.max
          ) {
            size.onChange(parsed);
          }
        }}
      />
    </div>
  );
  return (
    <SettingsRow
      {...(id !== undefined ? { id } : {})}
      title={title}
      description={description}
      resetAction={resetAction}
      control={control}
    >
      {preview}
    </SettingsRow>
  );
}

const LEGACY_FEATURE_TARGET_IDS: ReadonlySet<string> = new Set([
  "legacy-context-window-indicator",
  "legacy-sidebar",
]);

function LegacyFeaturesSection() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const targetRef = useSettingsSearchTarget<HTMLElement>("legacy-features");
  const lastExpandedTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (searchTargetId === null) {
      lastExpandedTargetRef.current = null;
      return;
    }
    if (!LEGACY_FEATURE_TARGET_IDS.has(searchTargetId)) return;
    if (lastExpandedTargetRef.current === searchTargetId) return;
    lastExpandedTargetRef.current = searchTargetId;
    setOpen(true);
  }, [searchTargetId]);

  return (
    <section id="legacy-features" ref={targetRef} tabIndex={-1}>
      <Collapsible
        trigger={<Text color="secondary">Legacy features</Text>}
        isOpen={open}
        onOpenChange={setOpen}
        chevronPosition="start"
      >
        {/* Mounted only while open, so a search target inside mounts once it can be seen. */}
        {open ? (
          <SettingsGroup>
            <SettingsRow
              {...searchableSetting("legacy-context-window-indicator")}
              description="Shows context window usage as a circular indicator in the composer."
              control={
                <Switch
                  size="sm"
                  isLabelHidden
                  value={settings.contextWindowMeterEnabled}
                  onChange={(checked) =>
                    updateSettings({
                      contextWindowMeterEnabled: Boolean(checked),
                    })
                  }
                  label="Context window indicator (legacy)"
                />
              }
            />
          </SettingsGroup>
        ) : null}
      </Collapsible>
    </section>
  );
}

export function GeneralSettingsPanel() {
  const modifierLabel = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const sendShortcutOptions = [
    { value: "enter", label: "Enter" },
    {
      value: "mod-enter-multiline",
      label: `${modifierLabel} + Enter for multiline prompts`,
    },
    { value: "mod-enter", label: `${modifierLabel} + Enter always` },
  ] as const;
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const navigate = useNavigate();
  const [sidebarLines, setSidebarLines] = useSidebarLines();

  return (
    <SettingsPageContainer
      title="General"
      description="How new threads start, and how Agents behaves while you work."
    >
      <ProjectDefaultsSettings />
      <SettingsSection id="organization" title="Threads">
        {/* agents: the sidebar lists a thread on one line, by day, as BB's; or as a card. */}
        <SettingsRow
          {...searchableSetting("sidebar-thread-cards")}
          description="Show each thread on two lines, with where it works, in sections you can drag it between. Off, the sidebar lists one line a thread, by day."
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={!sidebarLines}
              onChange={(checked) => setSidebarLines(!checked)}
              label="Threads as cards in the sidebar"
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["compactIdleThreads"]}
          {...searchableSetting("compact-idle-threads")}
          description="Compact long idle Claude threads just before their prompt cache expires, so coming back costs less."
          resetAction={
            settings.compactIdleThreads !==
            DEFAULT_UNIFIED_SETTINGS.compactIdleThreads ? (
              <SettingResetButton
                label="compact idle Claude threads"
                onClick={() =>
                  updateSettings({
                    compactIdleThreads:
                      DEFAULT_UNIFIED_SETTINGS.compactIdleThreads,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.compactIdleThreads}
              onChange={(checked) =>
                updateSettings({ compactIdleThreads: Boolean(checked) })
              }
              label="Compact idle Claude threads (beta)"
            />
          }
        />
      </SettingsSection>

      <SettingsSection id="behavior" title="Behaviour">
        <NotificationSettings />
        <SettingsRow
          {...searchableSetting("in-app-notifications")}
          description="Show a toast when another thread finishes, fails, or needs input or approval, while this app has focus."
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.inAppNotificationsEnabled}
              onChange={(checked) =>
                updateSettings({ inAppNotificationsEnabled: checked })
              }
              label="In-app notifications"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("time-format")}
          description="System default follows your browser or OS clock preference."
          resetAction={
            settings.timestampFormat !==
            DEFAULT_UNIFIED_SETTINGS.timestampFormat ? (
              <SettingResetButton
                label="time format"
                onClick={() =>
                  updateSettings({
                    timestampFormat: DEFAULT_UNIFIED_SETTINGS.timestampFormat,
                  })
                }
              />
            ) : null
          }
          control={
            <Selector
              presentation="adaptive"
              size="sm"
              label="Timestamp format"
              isLabelHidden
              value={settings.timestampFormat}
              options={(["locale", "12-hour", "24-hour"] as const).map(
                (value) => ({
                  value,
                  label: TIMESTAMP_FORMAT_LABELS[value],
                }),
              )}
              onChange={(value) => {
                if (
                  value === "locale" ||
                  value === "12-hour" ||
                  value === "24-hour"
                ) {
                  updateSettings({ timestampFormat: value });
                }
              }}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["responseStreaming"]}
          {...searchableSetting("response-streaming")}
          description={
            RESPONSE_STREAMING_MODE_DESCRIPTIONS[settings.responseStreaming]
          }
          resetAction={
            settings.responseStreaming !==
            DEFAULT_UNIFIED_SETTINGS.responseStreaming ? (
              <SettingResetButton
                label="response streaming"
                onClick={() =>
                  updateSettings({
                    responseStreaming:
                      DEFAULT_UNIFIED_SETTINGS.responseStreaming,
                  })
                }
              />
            ) : null
          }
          control={
            <Selector
              presentation="adaptive"
              size="sm"
              label="Response streaming"
              isLabelHidden
              value={settings.responseStreaming}
              options={(["turn", "paragraph"] as const).map((value) => ({
                value,
                label: RESPONSE_STREAMING_MODE_LABELS[value],
                description: RESPONSE_STREAMING_MODE_DESCRIPTIONS[value],
              }))}
              // agents: the row's select is one line, as wide as the others.
              renderValue={(option) => (
                <span className="block truncate">
                  {
                    RESPONSE_STREAMING_MODE_VALUES[
                      option.value as ResponseStreaming
                    ]
                  }
                </span>
              )}
              onChange={(value) => {
                if (value === "turn" || value === "paragraph") {
                  updateSettings({ responseStreaming: value });
                }
              }}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("hide-whitespace-changes")}
          description="Set whether the Changes panel ignores whitespace-only edits by default."
          resetAction={
            settings.diffIgnoreWhitespace !==
            DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace ? (
              <SettingResetButton
                label="diff whitespace changes"
                onClick={() =>
                  updateSettings({
                    diffIgnoreWhitespace:
                      DEFAULT_UNIFIED_SETTINGS.diffIgnoreWhitespace,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.diffIgnoreWhitespace}
              onChange={(checked) =>
                updateSettings({ diffIgnoreWhitespace: Boolean(checked) })
              }
              label="Hide whitespace changes by default"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("default-diff-file-state")}
          description="Start with files expanded or collapsed when opening diffs or a pull request's Code tab."
          resetAction={
            settings.diffFilesCollapsed !==
            DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed ? (
              <SettingResetButton
                label="default diff file state"
                onClick={() =>
                  updateSettings({
                    diffFilesCollapsed:
                      DEFAULT_UNIFIED_SETTINGS.diffFilesCollapsed,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              size="sm"
              label="Default diff file state"
              value={settings.diffFilesCollapsed ? "collapsed" : "expanded"}
              onChange={(value) => {
                if (value === "expanded" || value === "collapsed") {
                  updateSettings({ diffFilesCollapsed: value === "collapsed" });
                }
              }}
            >
              <SegmentedControlItem value="expanded" label="Expanded" />
              <SegmentedControlItem value="collapsed" label="Collapsed" />
            </SegmentedControl>
          }
        />
        <SettingsRow
          {...searchableSetting("diff-layout")}
          description="Show diffs stacked or side by side. The toggle in the diff toolbar changes this too."
          resetAction={
            settings.diffLayout !== DEFAULT_UNIFIED_SETTINGS.diffLayout ? (
              <SettingResetButton
                label="diff layout"
                onClick={() =>
                  updateSettings({
                    diffLayout: DEFAULT_UNIFIED_SETTINGS.diffLayout,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              size="sm"
              label="Diff layout"
              value={settings.diffLayout}
              onChange={(value) => {
                if (value === "stacked" || value === "split") {
                  updateSettings({ diffLayout: value });
                }
              }}
            >
              <SegmentedControlItem
                value="stacked"
                label={DIFF_LAYOUT_LABELS.stacked}
              />
              <SegmentedControlItem
                value="split"
                label={DIFF_LAYOUT_LABELS.split}
              />
            </SegmentedControl>
          }
        />

        <SettingsRow
          {...searchableSetting("skills-in-slash-menu")}
          description="Also include skills in the / command menu. Skills always appear when you type $."
          resetAction={
            settings.showSkillsInSlashMenu !==
            DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu ? (
              <SettingResetButton
                label="skills in slash menu"
                onClick={() =>
                  updateSettings({
                    showSkillsInSlashMenu:
                      DEFAULT_UNIFIED_SETTINGS.showSkillsInSlashMenu,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.showSkillsInSlashMenu}
              onChange={(checked) =>
                updateSettings({ showSkillsInSlashMenu: Boolean(checked) })
              }
              label="Show skills in slash menu"
            />
          }
        />

        <SettingsRow
          {...searchableSetting("composer-rich-text")}
          description="Show formatted Markdown as you type."
          resetAction={
            settings.composerRichTextEnabled !==
            DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled ? (
              <SettingResetButton
                label="rich text composer"
                onClick={() =>
                  updateSettings({
                    composerRichTextEnabled:
                      DEFAULT_UNIFIED_SETTINGS.composerRichTextEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.composerRichTextEnabled}
              onChange={(checked) =>
                updateSettings({ composerRichTextEnabled: Boolean(checked) })
              }
              label="Rich text composer"
            />
          }
        />

        <SettingsRow
          {...searchableSetting("composer-collapse")}
          description="Rest the composer of an existing thread into a single line when you scroll the conversation. Focus the composer or start typing to expand it again."
          resetAction={
            settings.composerCollapseOnScroll !==
            DEFAULT_UNIFIED_SETTINGS.composerCollapseOnScroll ? (
              <SettingResetButton
                label="collapse composer on scroll"
                onClick={() =>
                  updateSettings({
                    composerCollapseOnScroll:
                      DEFAULT_UNIFIED_SETTINGS.composerCollapseOnScroll,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.composerCollapseOnScroll}
              onChange={(checked) =>
                updateSettings({ composerCollapseOnScroll: Boolean(checked) })
              }
              label="Collapse composer on scroll"
            />
          }
        />

        <SettingsRow
          {...searchableSetting("send-shortcut")}
          description="Choose when Enter sends a prompt or inserts a new line"
          resetAction={
            settings.sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
              <SettingResetButton
                label="send shortcut"
                onClick={() =>
                  updateSettings({
                    sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut,
                  })
                }
              />
            ) : null
          }
          control={
            <Selector
              presentation="adaptive"
              size="sm"
              label="Send shortcut"
              isLabelHidden
              value={settings.sendShortcut}
              options={sendShortcutOptions.map((option) => ({ ...option }))}
              onChange={(value) => {
                const option = sendShortcutOptions.find(
                  (option) => option.value === value,
                );
                if (option) updateSettings({ sendShortcut: option.value });
              }}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["followUp"]}
          {...searchableSetting("follow-up-behavior")}
          description={
            "Queue follow-ups while the agent runs or steer the current run. " +
            (settings.sendShortcut === "mod-enter-multiline"
              ? `Press ${modifierLabel} + Enter for single-line prompts or ${modifierLabel} + Shift + Enter for multiline prompts to do the opposite for one message.`
              : `Press ${modifierLabel}${settings.sendShortcut === "mod-enter" ? " + Shift" : ""} + Enter to do the opposite for one message.`)
          }
          resetAction={
            settings.followUp !== DEFAULT_UNIFIED_SETTINGS.followUp ? (
              <SettingResetButton
                label="follow-up behaviour"
                onClick={() =>
                  updateSettings({
                    followUp: DEFAULT_UNIFIED_SETTINGS.followUp,
                  })
                }
              />
            ) : null
          }
          control={
            <SegmentedControl
              size="sm"
              label="Follow-up behaviour"
              value={settings.followUp}
              onChange={(value) => {
                if (value === "queue" || value === "steer") {
                  updateSettings({ followUp: value });
                }
              }}
            >
              <SegmentedControlItem value="queue" label="Queue" />
              <SegmentedControlItem value="steer" label="Steer" />
            </SegmentedControl>
          }
        />
      </SettingsSection>

      <SettingsSection id="confirmations" title="Confirmations">
        <SettingsRow
          {...searchableSetting("unpin-confirmation")}
          description="Ask before unpinning a thread from the pinned section."
          resetAction={
            settings.confirmThreadUnpin !==
            DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin ? (
              <SettingResetButton
                label="unpin confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadUnpin:
                      DEFAULT_UNIFIED_SETTINGS.confirmThreadUnpin,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.confirmThreadUnpin}
              onChange={(checked) =>
                updateSettings({ confirmThreadUnpin: Boolean(checked) })
              }
              label="Confirm thread unpinning"
            />
          }
        />

        <SettingsRow
          {...searchableSetting("archive-confirmation")}
          description="Require a second click on the inline archive action before a thread is archived."
          resetAction={
            settings.confirmThreadArchive !==
            DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive ? (
              <SettingResetButton
                label="archive confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadArchive:
                      DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.confirmThreadArchive}
              onChange={(checked) =>
                updateSettings({ confirmThreadArchive: Boolean(checked) })
              }
              label="Confirm thread archiving"
            />
          }
        />

        <SettingsRow
          {...searchableSetting("delete-confirmation")}
          description="Ask before deleting a thread and its chat history."
          resetAction={
            settings.confirmThreadDelete !==
            DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete ? (
              <SettingResetButton
                label="delete confirmation"
                onClick={() =>
                  updateSettings({
                    confirmThreadDelete:
                      DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              size="sm"
              isLabelHidden
              value={settings.confirmThreadDelete}
              onChange={(checked) =>
                updateSettings({ confirmThreadDelete: Boolean(checked) })
              }
              label="Confirm thread deletion"
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="Diagnostics">
        <SettingsRow
          {...searchableSetting("open-source-licenses")}
          // agents: the product's name.
          description="Notices for dependencies, assets, and optional tools used by Agents."
          control={
            <Button
              size="sm"
              label="View licenses"
              onClick={() =>
                void navigate({ to: "/settings/open-source-licenses" })
              }
            />
          }
        />
      </SettingsSection>

      <LegacyFeaturesSection />
    </SettingsPageContainer>
  );
}

/**
 * agents: archiving is `threads.archive`; where the backend does not serve it there is nothing
 * archived to show, and the page says so.
 */
export function ArchivedThreadsPanel() {
  if (!serves("threads.archive")) {
    return (
      <SettingsPageContainer title="Archive">
        <SettingsSection title={searchableSetting("archive").title}>
          <SettingsNote className="py-3">{NOT_AVAILABLE_YET}</SettingsNote>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return <ArchivedThreadsList />;
}

function ArchivedThreadsList() {
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const { threads: archivedRows, isLoading: isLoadingArchive } =
    useArchivedThreads();

  // Every thread is in the server's one workspace: one group of archived threads.
  const archivedThreads = archivedRows.toSorted((left, right) => {
    const leftKey = left.archivedAt ?? left.createdAt;
    const rightKey = right.archivedAt ?? right.createdAt;
    return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
  });
  const archivedGroups =
    archivedThreads.length === 0
      ? []
      : [{ key: "archived", threads: archivedThreads }];

  const handleArchivedThreadContextMenu = async (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const clicked = await api.contextMenu.show(
      [
        { id: "unarchive", label: "Unarchive" },
        { id: "delete", label: "Delete", destructive: true },
      ],
      position,
    );

    if (clicked === "unarchive") {
      const result = await unarchiveThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to unarchive thread",
            description:
              error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
      return;
    }

    if (clicked === "delete") {
      const result = await confirmAndDeleteThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to delete thread",
            description:
              error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
    }
  };

  return (
    <SettingsPageContainer
      title="Archive"
      description="Threads you archived. Unarchive one to bring it back to the sidebar."
    >
      {archivedGroups.length === 0 ? (
        <SettingsSection
          id={isLoadingArchive ? undefined : searchableSetting("archive").id}
          title={searchableSetting("archive").title}
        >
          <div className="py-6">
            {isLoadingArchive ? (
              <div className="flex justify-center py-6">
                <Spinner size="lg" label="Loading archived threads" />
              </div>
            ) : (
              <EmptyState
                isCompact
                icon={<ArchiveIcon className="size-6" />}
                title="No archived threads"
                description="Archived threads will appear here."
              />
            )}
          </div>
        </SettingsSection>
      ) : (
        archivedGroups.map(({ key, threads: projectThreads }, index) => (
          <SettingsSection
            key={key}
            id={index === 0 ? searchableSetting("archive").id : undefined}
            // agents: with one hidden project its name ("No project") and icon say nothing.
            title={"Archived threads"}
            icon={undefined}
          >
            {projectThreads.map((thread) => (
              <SettingsRow
                key={`${thread.id}`}
                onContextMenu={(event) => {
                  event.preventDefault();
                  void (async () => {
                    const result = await settlePromise(() =>
                      handleArchivedThreadContextMenu(
                        scopeThreadRef(thread.id),
                        {
                          x: event.clientX,
                          y: event.clientY,
                        },
                      ),
                    );
                    if (result._tag === "Failure") {
                      const error = squashAtomCommandFailure(result);
                      toastManager.add(
                        stackedThreadToast({
                          type: "error",
                          title: "Archived thread action failed",
                          description:
                            error instanceof Error
                              ? error.message
                              : "An error occurred.",
                        }),
                      );
                    }
                  })();
                }}
                title={thread.title}
                description={
                  <span>
                    Archived{" "}
                    <RelativeTime
                      timestamp={thread.archivedAt ?? thread.createdAt}
                    />
                    {", created "}
                    <RelativeTime timestamp={thread.createdAt} />
                  </span>
                }
                control={
                  <Button
                    size="sm"
                    label="Unarchive"
                    icon={<ArchiveX className="size-3.5" />}
                    onClick={() => {
                      void (async () => {
                        const result = await unarchiveThread(
                          scopeThreadRef(thread.id),
                        );
                        if (result._tag === "Success") return;
                        if (!isAtomCommandInterrupted(result)) {
                          const error = squashAtomCommandFailure(result);
                          toastManager.add(
                            stackedThreadToast({
                              type: "error",
                              title: "Failed to unarchive thread",
                              description:
                                error instanceof Error
                                  ? error.message
                                  : "An error occurred.",
                            }),
                          );
                        }
                      })();
                    }}
                  />
                }
              />
            ))}
          </SettingsSection>
        ))
      )}
    </SettingsPageContainer>
  );
}
