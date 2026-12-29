import { CliCommandSettingsSectionContent } from "@/components/settings/CliCommandSettingsSection";
import { CliSkillsSettingsSectionContent } from "@/components/settings/CliSkillsSettingsSection";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  defaultAppTheme,
  type AppTheme,
  defaultAppSettings,
  type PluginThemeMeta,
} from "@bb/domain";
import { VoiceInputSettingsSectionContent } from "@/components/settings/VoiceInputSettingsSection";
import { KeyboardSettingsSection } from "@/components/settings/KeyboardSettingsSection";
import { MarketplacesSettingsSection } from "@/components/settings/MarketplacesSettingsSection";
import {
  SettingsStoryChrome,
  type SettingsStoryRoute,
  useSettingsStoryRoute,
} from "../../.ladle/story-settings-chrome";
import {
  SettingsStoryFixtures,
  SettingsUpdatesStory,
} from "../../.ladle/settings-story-fixtures";
import type { ThemePreference } from "@/hooks/useTheme";
import type { AudioInputDeviceOption } from "@/hooks/useAudioInputDevices";
import { useAudioInputDevicePreferenceValue } from "@/lib/audio-input-device-preference";
import { AppearanceSettingsSection } from "@/components/settings/sections/appearance";
import {
  GeneralSettingsSection,
  PrivacySettingsSection,
} from "@/components/settings/sections/general";

export default {
  title: "settings/Settings",
};

const audioInputDevices: AudioInputDeviceOption[] = [
  { deviceId: "macbook-mic", label: "MacBook Pro Microphone" },
  { deviceId: "studio-mic", label: "Studio Display Microphone" },
];

const themePackPalettes: PluginThemeMeta[] = Array.from(
  { length: 180 },
  (_, index) => ({
    id: `plugin:theme-pack:palette-${index + 1}`,
    pluginId: "theme-pack",
    name: `Palette ${index + 1}`,
    description: null,
  }),
);

function useSettingsStoryState() {
  const [themePreference, setThemePreference] =
    useState<ThemePreference>("system");
  const [appearance, setAppearance] = useState<AppTheme>({
    ...defaultAppTheme,
    faviconColor: "red",
  });
  const [navigateToThreadAfterCreate, setNavigateToThreadAfterCreate] =
    useState(false);
  const [openLinksInAppBrowser, setOpenLinksInAppBrowser] = useState(false);
  const [rewriteLocalhostLinks, setRewriteLocalhostLinks] = useState(true);
  const [steerActiveThreadOnEnter, setSteerActiveThreadOnEnter] =
    useState(false);
  const [confirmThreadArchive, setConfirmThreadArchive] = useState(true);
  const [confirmDesktopQuit, setConfirmDesktopQuit] = useState(true);
  const [keepHistoryAfterContextClear, setKeepHistoryAfterContextClear] =
    useState(false);
  const [summarizeShellCommands, setSummarizeShellCommands] = useState(true);
  const [streamerMode, setStreamerMode] = useState(false);
  const [telemetryEnabled, setTelemetryEnabled] = useState(true);
  const [managedBranchPrefix, setManagedBranchPrefix] = useState(
    defaultAppSettings.managedBranchPrefix,
  );
  const [showDiagnosticEvents, setShowDiagnosticEvents] = useState(false);

  return {
    appearance,
    managedBranchPrefix,
    navigateToThreadAfterCreate,
    openLinksInAppBrowser,
    rewriteLocalhostLinks,
    steerActiveThreadOnEnter,
    confirmThreadArchive,
    setConfirmThreadArchive,
    confirmDesktopQuit,
    setConfirmDesktopQuit,
    keepHistoryAfterContextClear,
    setKeepHistoryAfterContextClear,
    summarizeShellCommands,
    setSummarizeShellCommands,
    streamerMode,
    telemetryEnabled,
    setTelemetryEnabled,
    showDiagnosticEvents,
    setAppearance,
    setManagedBranchPrefix,
    setNavigateToThreadAfterCreate,
    setOpenLinksInAppBrowser,
    setRewriteLocalhostLinks,
    setSteerActiveThreadOnEnter,
    setStreamerMode,
    setShowDiagnosticEvents,
    setThemePreference,
    themePreference,
  };
}

function VoiceInputStory() {
  const preferredDeviceId = useAudioInputDevicePreferenceValue();

  return (
    <VoiceInputSettingsSectionContent
      devices={audioInputDevices}
      errorMessage={null}
      isLoading={false}
      isSupported={true}
      onRefresh={() => undefined}
      preferredDeviceId={preferredDeviceId}
    />
  );
}

function GeneralSettingsStory({
  desktopBrowserAvailable = false,
}: {
  desktopBrowserAvailable?: boolean;
}) {
  const state = useSettingsStoryState();
  const [resumeThreadsAfterRestart, setResumeThreadsAfterRestart] =
    useState(false);
  const [terminalCopyOnSelect, setTerminalCopyOnSelect] = useState(true);

  return (
    <>
      <GeneralSettingsSection
        resumeThreadsAfterRestart={resumeThreadsAfterRestart}
        onResumeThreadsAfterRestartChange={setResumeThreadsAfterRestart}
        confirmDesktopQuit={state.confirmDesktopQuit}
        desktopQuitConfirmationAvailable={desktopBrowserAvailable}
        onConfirmDesktopQuitChange={state.setConfirmDesktopQuit}
        confirmThreadArchive={state.confirmThreadArchive}
        onConfirmThreadArchiveChange={state.setConfirmThreadArchive}
        keepHistoryAfterContextClear={state.keepHistoryAfterContextClear}
        onKeepHistoryAfterContextClearChange={
          state.setKeepHistoryAfterContextClear
        }
        summarizeShellCommands={state.summarizeShellCommands}
        onSummarizeShellCommandsChange={state.setSummarizeShellCommands}
        desktopBrowserAvailable={desktopBrowserAvailable}
        generalSettingsDisabled={false}
        terminalCopyOnSelect={terminalCopyOnSelect}
        onTerminalCopyOnSelectChange={setTerminalCopyOnSelect}
        managedBranchPrefix={state.managedBranchPrefix}
        onManagedBranchPrefixChange={state.setManagedBranchPrefix}
        navigateToThreadAfterCreate={state.navigateToThreadAfterCreate}
        onNavigateToThreadAfterCreateChange={
          state.setNavigateToThreadAfterCreate
        }
        onOpenLinksInAppBrowserChange={state.setOpenLinksInAppBrowser}
        onRewriteLocalhostLinksChange={state.setRewriteLocalhostLinks}
        onSteerActiveThreadOnEnterChange={state.setSteerActiveThreadOnEnter}
        openLinksInAppBrowser={state.openLinksInAppBrowser}
        rewriteLocalhostLinks={state.rewriteLocalhostLinks}
        steerActiveThreadOnEnter={state.steerActiveThreadOnEnter}
      />
      <CliCommandSettingsSectionContent
        onChange={() => {}}
        pending={false}
        status={{
          installedPath: null,
          onPath: false,
          shadowedBy: null,
          supported: true,
        }}
      />
      <CliSkillsSettingsSectionContent
        hasConnectedMachine={false}
        onOpenPicker={() => {}}
        pending={false}
        statusBadge={null}
      />
      <VoiceInputStory />
      <PrivacySettingsSection
        onStreamerModeChange={state.setStreamerMode}
        telemetryEnabled={state.telemetryEnabled}
        onTelemetryEnabledChange={state.setTelemetryEnabled}
        streamerMode={state.streamerMode}
        disabled={false}
        enabled={state.showDiagnosticEvents}
        onEnabledChange={state.setShowDiagnosticEvents}
      />
    </>
  );
}

function AppearanceSettingsStory() {
  const state = useSettingsStoryState();

  return (
    <AppearanceSettingsSection
      appearance={state.appearance}
      appearanceDisabled={false}
      customThemes={["Monochrome Lab", "Low Contrast"]}
      pluginThemes={themePackPalettes}
      faviconColor={state.appearance.faviconColor}
      onAppearanceThemeChange={(themeId) =>
        state.setAppearance((current) => ({ ...current, themeId }))
      }
      onAppearanceThemePrefetch={() => undefined}
      onAppearanceThemePreview={() => undefined}
      onCreatePalette={() => undefined}
      onFaviconColorChange={(faviconColor) =>
        state.setAppearance((current) => ({ ...current, faviconColor }))
      }
      onThemePreferenceChange={state.setThemePreference}
      themePreference={state.themePreference}
    />
  );
}

function SettingsStoryContent({ route }: { route: SettingsStoryRoute }) {
  if (route.kind === "machine" || route.kind === "project") return null;

  switch (route.id) {
    case "appearance":
      return <AppearanceSettingsStory />;
    case "keyboard":
      return <KeyboardSettingsSection />;
    case "updates":
      return <SettingsUpdatesStory />;
    case "marketplaces":
      return <MarketplacesSettingsSection />;
    case "general":
      return (
        <>
          <GeneralSettingsStory desktopBrowserAvailable />
        </>
      );
    default:
      return null;
  }
}

export function FullPage() {
  const navigate = useNavigate();
  const route = useSettingsStoryRoute();
  const initializedFromStoryPath = useRef(false);
  useEffect(() => {
    if (initializedFromStoryPath.current) return;
    initializedFromStoryPath.current = true;
    const storyPath =
      new URLSearchParams(window.location.hash.slice(1)).get("settingsPath") ??
      new URLSearchParams(window.location.search).get("settingsPath");
    if (storyPath?.startsWith("/settings") === true) {
      void navigate(storyPath, { replace: true });
    }
  }, [navigate]);

  return (
    <SettingsStoryFixtures>
      <SettingsStoryChrome contentOwnsPageShell={route.kind !== "section"}>
        <SettingsStoryContent route={route} />
      </SettingsStoryChrome>
    </SettingsStoryFixtures>
  );
}
