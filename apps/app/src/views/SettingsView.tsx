import { ApplicationLinkApprovalsSettings } from "@/components/settings/ApplicationLinkApprovalsSettings";
import { useOpenNewThread } from "@/hooks/useOpenNewThread";
import { MobileAppSection } from "@/components/settings/MobileAppSection";
import { DevicesSettingsSection } from "@/components/settings/DevicesSettingsSection";
import { MachineEnvironmentSettings } from "@/components/settings/MachineEnvironmentSettings";
import { MachineAccessSettings } from "@/components/settings/MachineAccessSettings";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Navigate, useLocation, matchPath } from "react-router-dom";
import "@bb/shared-ui/icon-extended";
import {
  builtInThemes,
  defaultAppSettings,
  defaultAppTheme,
  defaultExperiments,
  earlyAdopterExperiments,
  experimentKeys,
  managedBranchPrefixSchema,
  type AppTheme,
  type ExperimentKey,
  type Experiments,
  type FaviconColorPreference,
  type PluginThemeMeta,
} from "@bb/domain";
import type {
  WorkspaceOpenTarget,
  WorkspaceOpenTargetId,
} from "@bb/host-daemon-contract";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { StaticPlaceholder } from "@/components/ui/static-placeholder";
import { Switch } from "@bb/shared-ui/switch";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { PageShell } from "@/components/ui/page-shell.js";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { WorkspaceOpenTargetIcon } from "@/components/workspace-open-target/WorkspaceOpenTargetIcon";
import {
  setPreferredTheme,
  useThemePreference,
  type ThemePreference,
} from "@/hooks/useTheme";
import { useHostDaemon, useLocalHostDaemonAccess } from "@/hooks/useHostDaemon";
import { useSettledLocalOpenTargetAccess } from "@/lib/local-open-target-access-memory";
import { useAppThemePreview } from "@/hooks/useAppThemePreview";
import { ProvidersSettingsSection } from "@/components/settings/ProvidersSettingsSection";
import { SidebarFooterSettings } from "@/components/settings/SidebarFooterSettings";
import {
  MarkdownRendererChoicesSection,
  FileOpenerChoicesSection,
  PluginSlotChoiceRows,
} from "@/components/settings/PluginChoiceSettings";
import { SplitDimmingSetting } from "@/components/settings/SplitDimmingSetting";
import { useSettingsNavState } from "@/components/settings/settings-nav";
import {
  SettingsPage,
  settingsPageOwnsHeader,
} from "@/components/settings/SettingsPage";
import { useRevealSettingsSearchTarget } from "@/components/settings/useRevealSettingsSearchTarget";
import { PluginsOverview } from "@/components/plugin/PluginsOverview";
import { PluginDetailPaneView } from "@/views/ToolsView";
import { SETTINGS_PLUGIN_ROUTE_PATH } from "@/lib/route-paths";
import { PluginSettingsPage } from "@/components/plugin/PluginSettings";
import { VoiceInputSettingsSection } from "@/components/settings/VoiceInputSettingsSection";
import { AiServicesSettingsSection } from "@/components/settings/AiServicesSettingsSection";
import { CommunitySettingsSection } from "@/components/settings/CommunitySettingsSection";
import { UpdatesSettingsSection } from "@/components/settings/UpdatesSettingsSection";
import { KeyboardSettingsSection } from "@/components/settings/KeyboardSettingsSection";
import { BrowserSettingsSection } from "@/components/settings/BrowserSettingsSection";
import {
  MachinesSettingsSection,
  useMachinesSettingsReady,
} from "@/components/settings/MachinesSettingsSection";
import { useTopDownReveal } from "@/lib/top-down-reveal";
import { ProjectsSettingsSection } from "@/components/settings/ProjectsSettingsSection";
import { ArchivedThreadsSettingsSection } from "@/components/settings/ArchivedThreadsSettingsSection";
import { CliCommandSettingsSection } from "@/components/settings/CliCommandSettingsSection";
import { CliSkillsSettingsSection } from "@/components/settings/CliSkillsSettingsSection";
import { MarketplacesSettingsSection } from "@/components/settings/MarketplacesSettingsSection";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import {
  useUpdateAppearance,
  useUpdateExperiments,
} from "@/hooks/mutations/settings-page-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useWorkspaceOpenTargets } from "@/hooks/useWorkspaceOpenTargets";
import { useIsDesktopLocalServerActive } from "@/hooks/useServerChoices";
import { isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import {
  FAVICON_COLOR_VALUES,
  getFaviconGlyphHref,
} from "@/lib/favicon-color-preference";
import { useOpenLinksInAppBrowserPreference } from "@/lib/in-app-browser-link-preference";
import { useRewriteLocalhostLinksPreference } from "@/lib/localhost-link-rewrite-preference";
import { localhostLinkRewriteDescription } from "@/lib/localhost-link-rewrite-description";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import { useNavigateToThreadAfterCreatePreference } from "@/lib/root-compose-create-preference";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  resolvePreferredWorkspaceOpenTarget,
  supportsWorkspaceOpenTargetCapability,
  useFileOpenTargetPreference,
  useWorkspaceOpenTargetPreference,
  type StoredWorkspaceOpenTargetPreference,
  type WorkspaceOpenTargetCapability,
} from "@/lib/workspace-open-target-preference";
import { getWorkspaceOpenTargetFallbackLabel } from "@/components/workspace-open-target/workspace-open-target-display";
import type { LocalHostDaemonAccessState } from "@/lib/local-host-daemon-access";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";

const LOCAL_EDITOR_INTEGRATION_DOCS_URL =
  "https://github.com/get-bb/bb/blob/main/docs/multiple-devices.md#open-bb-from-another-browser";

interface ThemePreferenceOption {
  label: string;
  value: ThemePreference;
}

interface FaviconColorOption {
  label: string;
  value: FaviconColorPreference;
}

interface LocalOpenTargetPreferenceDefinition {
  capability: WorkspaceOpenTargetCapability;
  emptyDescription: string;
  label: string;
}

interface LocalOpenTargetPreferenceControlProps {
  definition: LocalOpenTargetPreferenceDefinition;
  isLoading: boolean;
  onTargetChange: (targetId: WorkspaceOpenTargetId) => void;
  preferredTargetId: StoredWorkspaceOpenTargetPreference;
  targets: WorkspaceOpenTarget[];
}

export interface LocalOpenTargetSettingsSectionProps {
  accessState: LocalHostDaemonAccessState;
  directoryTargetId: StoredWorkspaceOpenTargetPreference;
  fileTargetId: StoredWorkspaceOpenTargetPreference;
  hasDaemon: boolean;
  isLoading: boolean;
  onDirectoryTargetChange: (targetId: WorkspaceOpenTargetId) => void;
  onFileTargetChange: (targetId: WorkspaceOpenTargetId) => void;
  onRequestAccess: () => Promise<boolean>;
  targets: WorkspaceOpenTarget[];
}

interface FaviconColorSettingsControlProps {
  disabled: boolean;
  faviconColor: FaviconColorPreference;
  onFaviconColorChange: (faviconColor: FaviconColorPreference) => void;
}

interface AppearanceSettingsSectionProps {
  appearance: AppTheme;
  appearanceDisabled: boolean;
  customThemes: readonly string[];
  pluginThemes: readonly PluginThemeMeta[];
  faviconColor: FaviconColorPreference;
  onAppearanceThemeChange: (themeId: string) => void;
  onAppearanceThemePrefetch: (themeIds: readonly string[]) => void;
  onAppearanceThemePreview: (themeId: string | null) => void;
  onCreatePalette: () => void;
  onFaviconColorChange: (faviconColor: FaviconColorPreference) => void;
  onThemePreferenceChange: (themePreference: ThemePreference) => void;
  themePreference: ThemePreference;
}

interface GeneralSettingsSectionProps {
  confirmDesktopQuit: boolean;
  desktopQuitConfirmationAvailable: boolean;
  onConfirmDesktopQuitChange: (enabled: boolean) => void;
  confirmThreadArchive: boolean;
  onConfirmThreadArchiveChange: (enabled: boolean) => void;
  keepHistoryAfterContextClear: boolean;
  onKeepHistoryAfterContextClearChange: (enabled: boolean) => void;
  resumeThreadsAfterRestart: boolean;
  onResumeThreadsAfterRestartChange: (enabled: boolean) => void;
  summarizeShellCommands: boolean;
  onSummarizeShellCommandsChange: (enabled: boolean) => void;
  desktopBrowserAvailable: boolean;
  generalSettingsDisabled: boolean;
  managedBranchPrefix: string;
  navigateToThreadAfterCreate: boolean;
  onManagedBranchPrefixChange: (prefix: string) => Promise<void> | void;
  onNavigateToThreadAfterCreateChange: (enabled: boolean) => void;
  onOpenLinksInAppBrowserChange: (enabled: boolean) => void;
  onRewriteLocalhostLinksChange: (enabled: boolean) => void;
  onSteerActiveThreadOnEnterChange: (enabled: boolean) => void;
  onTerminalCopyOnSelectChange: (enabled: boolean) => void;
  terminalCopyOnSelect: boolean;
  openLinksInAppBrowser: boolean;
  rewriteLocalhostLinks: boolean;
  steerActiveThreadOnEnter: boolean;
}

interface PrivacySettingsSectionProps {
  onStreamerModeChange: (enabled: boolean) => void;
  streamerMode: boolean;
  telemetryEnabled: boolean;
  onTelemetryEnabledChange: (enabled: boolean) => void;
  disabled: boolean;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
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

interface ExperimentsSettingsSectionProps {
  performanceDiagnosticsAvailable: boolean;
  disabled: boolean;
  earlyAdopter: boolean;
  onEarlyAdopterChange: (enabled: boolean) => void;
  experiments: Experiments;
  onExperimentChange: (key: ExperimentKey, enabled: boolean) => void;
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

const SETTINGS_DROPDOWN_TRIGGER_CLASS =
  "h-7 w-full justify-between border-border/60 bg-card px-2 text-xs @min-[36rem]/settings:w-36";
const SETTINGS_DROPDOWN_CONTENT_CLASS =
  "min-w-[var(--radix-dropdown-menu-trigger-width)]";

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

function FaviconColorPreview({ value }: { value: FaviconColorPreference }) {
  return (
    <span
      aria-hidden
      className={cn("size-4 shrink-0", value === "default" && "bg-foreground")}
      style={{
        mask: `url("${getFaviconGlyphHref()}") center / contain no-repeat`,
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
            className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
            aria-label="Favicon color"
            disabled={disabled}
          >
            <span className="flex min-w-0 items-center gap-2">
              <FaviconColorPreview value={faviconColor} />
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
              <FaviconColorPreview value={option.value} />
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

const DIRECTORY_TARGET_PREFERENCE: LocalOpenTargetPreferenceDefinition = {
  capability: "openDirectory",
  emptyDescription: "No local app can open directories.",
  label: "Directory default",
};

const FILE_TARGET_PREFERENCE: LocalOpenTargetPreferenceDefinition = {
  capability: "openFile",
  emptyDescription: "No local app can open files.",
  label: "File default",
};

function LocalOpenTargetPreferenceControl({
  definition,
  isLoading,
  onTargetChange,
  preferredTargetId,
  targets,
}: LocalOpenTargetPreferenceControlProps) {
  const compatibleTargets = useMemo(
    () =>
      targets.filter((target) =>
        supportsWorkspaceOpenTargetCapability({
          capability: definition.capability,
          target,
        }),
      ),
    [definition.capability, targets],
  );
  const resolvedTarget = useMemo(
    () =>
      resolvePreferredWorkspaceOpenTarget({
        capability: definition.capability,
        preferredTargetId,
        targets,
      }),
    [definition.capability, preferredTargetId, targets],
  );
  const unavailableMessage =
    compatibleTargets.length === 0 ? definition.emptyDescription : null;
  const selectedTargetId = resolvedTarget?.id ?? preferredTargetId;
  const buttonLabel =
    resolvedTarget?.label ??
    (preferredTargetId
      ? getWorkspaceOpenTargetFallbackLabel(preferredTargetId)
      : "Unavailable");

  return (
    <SettingsWithControl label={definition.label}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
            aria-label={definition.label}
            disabled={isLoading}
          >
            {isLoading ? (
              <span
                data-open-target-pending=""
                className="flex min-w-0 items-center gap-2"
              >
                <StaticPlaceholder className="size-5 shrink-0 rounded-sm" />
                <StaticPlaceholder className="h-3 w-16 rounded-sm" />
              </span>
            ) : (
              <span className="flex min-w-0 items-center gap-2">
                {selectedTargetId ? (
                  <WorkspaceOpenTargetIcon
                    {...(resolvedTarget
                      ? { target: resolvedTarget }
                      : { targetId: selectedTargetId })}
                    className="size-5"
                  />
                ) : null}
                <span className="min-w-0 truncate">{buttonLabel}</span>
              </span>
            )}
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
          {unavailableMessage ? (
            <div
              role="note"
              className="px-2 py-[0.3125rem] text-xs leading-snug text-foreground"
            >
              {unavailableMessage}
            </div>
          ) : (
            compatibleTargets.map((target) => (
              <DropdownMenuItem
                key={target.id}
                onSelect={() => onTargetChange(target.id)}
              >
                <WorkspaceOpenTargetIcon target={target} className="size-5" />
                <span className="min-w-0 truncate">{target.label}</span>
                <Icon
                  name="Check"
                  className={cn(
                    "ml-auto",
                    resolvedTarget?.id !== target.id && "opacity-0",
                    COARSE_POINTER_ICON_SIZE_CLASS,
                  )}
                />
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsWithControl>
  );
}

async function requestLocalOpenTargetAccess(
  onRequestAccess: () => Promise<boolean>,
  setPending: (pending: boolean) => void,
): Promise<void> {
  setPending(true);
  try {
    await onRequestAccess();
  } catch (error) {
    showMutationErrorToast({
      error,
      fallbackMessage: "Failed to connect to bb on this device",
    });
  } finally {
    setPending(false);
  }
}

export function LocalOpenTargetSettingsSection({
  accessState,
  directoryTargetId,
  fileTargetId,
  hasDaemon,
  isLoading,
  onDirectoryTargetChange,
  onFileTargetChange,
  onRequestAccess,
  targets,
}: LocalOpenTargetSettingsSectionProps) {
  const [accessRequestPending, setAccessRequestPending] = useState(false);

  if (accessState === "unavailable") {
    return null;
  }

  const handleRequestAccess = () =>
    requestLocalOpenTargetAccess(onRequestAccess, setAccessRequestPending);

  if (!hasDaemon) {
    const accessDenied = accessState === "denied";
    const accessAvailable = accessState === "available";
    const descriptionText = accessDenied
      ? "Your browser blocked access to bb on this device. Allow local network access for this site in browser settings, then reload bb."
      : accessAvailable
        ? "bb couldn’t connect to its local editor helper. Make sure the bb desktop app or CLI is running on this device, then retry. If it is already running, a remote browser origin may need to be configured."
        : "Connect this browser to bb on this device so it can discover installed editors. bb only contacts the local helper after you choose Enable; your browser may ask for local network access.";
    const buttonLabel = accessRequestPending
      ? accessAvailable
        ? "Retrying…"
        : "Enabling…"
      : accessDenied
        ? "Blocked"
        : accessAvailable
          ? "Retry"
          : "Enable";

    return (
      <SettingsSection title="Default apps">
        <SettingsWithControl
          label="Local editor integration"
          description={
            <>
              {descriptionText}{" "}
              <a
                href={LOCAL_EDITOR_INTEGRATION_DOCS_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-0.5 rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={(event) => {
                  event.preventDefault();
                  openUrlInExternalBrowser(LOCAL_EDITOR_INTEGRATION_DOCS_URL);
                }}
              >
                Setup guide
                <Icon
                  name="ExternalLink"
                  className="size-3 shrink-0"
                  aria-hidden
                />
              </a>
            </>
          }
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={accessRequestPending || accessDenied || isLoading}
            onClick={() => void handleRequestAccess()}
          >
            {buttonLabel}
          </Button>
        </SettingsWithControl>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="Default apps">
      <div className="space-y-5">
        <LocalOpenTargetPreferenceControl
          definition={DIRECTORY_TARGET_PREFERENCE}
          isLoading={isLoading}
          onTargetChange={onDirectoryTargetChange}
          preferredTargetId={directoryTargetId}
          targets={targets}
        />
        <LocalOpenTargetPreferenceControl
          definition={FILE_TARGET_PREFERENCE}
          isLoading={isLoading}
          onTargetChange={onFileTargetChange}
          preferredTargetId={fileTargetId}
          targets={targets}
        />
      </div>
    </SettingsSection>
  );
}

const IN_APP_BROWSER_LINK_SETTING_LABEL = "Open links in the in-app browser";
const REWRITE_LOCALHOST_LINKS_SETTING_LABEL = "Rewrite localhost links";
const NAVIGATE_TO_THREAD_AFTER_CREATE_SETTING_LABEL =
  "Navigate to threads on creation";
const DIAGNOSTIC_EVENTS_SETTING_LABEL = "Show diagnostic events";
const FOLLOW_UP_BEHAVIOR_SETTING_LABEL = "Default thread followup behavior";
const FOLLOW_UP_BEHAVIOR_OPTIONS = [
  {
    steerOnEnter: false,
    label: "Queue",
    description:
      "Enter adds a follow-up. It runs when the agent stops. Command+Enter (Ctrl+Enter on Windows and Linux) steers the run.",
  },
  {
    steerOnEnter: true,
    label: "Steer",
    description:
      "Enter steers the run now. Command+Enter (Ctrl+Enter on Windows and Linux) adds a follow-up for later.",
  },
] as const;
const STREAMER_MODE_SETTING_LABEL = "Streamer mode";
const MANAGED_BRANCH_PREFIX_SETTING_LABEL = "New branch prefix";
const MANAGED_BRANCH_PREFIX_EXAMPLE_SLUG = "fix-login-flow-thr_ab12cd34ef";

interface ManagedBranchPrefixSettingProps {
  disabled: boolean;
  onChange: (prefix: string) => Promise<void> | void;
  value: string;
}

function ManagedBranchPrefixSetting({
  disabled,
  onChange,
  value,
}: ManagedBranchPrefixSettingProps) {
  const [draft, setDraft] = useState(value);
  const [committedValue, setCommittedValue] = useState(value);
  if (value !== committedValue) {
    setCommittedValue(value);
    setDraft(value);
  }

  const valid = managedBranchPrefixSchema.safeParse(draft).success;
  const commit = () => {
    if (!valid) {
      setDraft(value);
      return;
    }
    if (draft !== value) {
      void Promise.resolve(onChange(draft)).catch(() => setDraft(value));
    }
  };

  return (
    <SettingsWithControl
      label={MANAGED_BRANCH_PREFIX_SETTING_LABEL}
      description={
        valid ? (
          `bb puts this in front of every branch it creates for a worktree, such as ${draft}${MANAGED_BRANCH_PREFIX_EXAMPLE_SLUG}. Leave it empty for no prefix.`
        ) : (
          <span className="text-destructive" role="alert">
            This prefix cannot start a valid git branch name.
          </span>
        )
      }
      controlPlacement="below"
    >
      <Input
        value={draft}
        aria-label={MANAGED_BRANCH_PREFIX_SETTING_LABEL}
        aria-invalid={!valid}
        disabled={disabled}
        placeholder="No prefix"
        className={cn(
          "h-8 font-mono text-xs",
          !valid && "border-destructive focus-visible:ring-destructive",
        )}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (isNonImeKey(event, "Enter")) {
            event.preventDefault();
            commit();
          }
          if (isNonImeKey(event, "Escape")) {
            event.preventDefault();
            setDraft(value);
          }
        }}
      />
    </SettingsWithControl>
  );
}

export function AppearanceSettingsSection({
  appearance,
  appearanceDisabled,
  customThemes,
  pluginThemes,
  faviconColor,
  onAppearanceThemeChange,
  onAppearanceThemePrefetch,
  onAppearanceThemePreview,
  onFaviconColorChange,
  onCreatePalette,
  onThemePreferenceChange,
  themePreference,
}: AppearanceSettingsSectionProps) {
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
    <>
      <SettingsSection title="Theme">
        <div className="space-y-5">
          <SettingsWithControl label="Theme">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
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
                  className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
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
                  <Icon
                    name="Plus"
                    className={COARSE_POINTER_ICON_SIZE_CLASS}
                  />
                  Create
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SettingsWithControl>

          <FaviconColorSettingsControl
            disabled={appearanceDisabled}
            faviconColor={faviconColor}
            onFaviconColorChange={onFaviconColorChange}
          />
        </div>
      </SettingsSection>
      <SettingsSection title="Interface">
        <div className="space-y-5">
          <SplitDimmingSetting />
          <PluginSlotChoiceRows />
          <SidebarFooterSettings />
        </div>
      </SettingsSection>
      <MarkdownRendererChoicesSection />
    </>
  );
}

export function GeneralSettingsSection({
  confirmDesktopQuit,
  desktopQuitConfirmationAvailable,
  onConfirmDesktopQuitChange,
  confirmThreadArchive,
  onConfirmThreadArchiveChange,
  keepHistoryAfterContextClear,
  onKeepHistoryAfterContextClearChange,
  summarizeShellCommands,
  onSummarizeShellCommandsChange,
  resumeThreadsAfterRestart,
  onResumeThreadsAfterRestartChange,
  desktopBrowserAvailable,
  generalSettingsDisabled,
  managedBranchPrefix,
  navigateToThreadAfterCreate,
  onManagedBranchPrefixChange,
  onNavigateToThreadAfterCreateChange,
  onOpenLinksInAppBrowserChange,
  onRewriteLocalhostLinksChange,
  onSteerActiveThreadOnEnterChange,
  onTerminalCopyOnSelectChange,
  terminalCopyOnSelect,
  openLinksInAppBrowser,
  rewriteLocalhostLinks,
  steerActiveThreadOnEnter,
}: GeneralSettingsSectionProps) {
  const localhostRewriteDescription = localhostLinkRewriteDescription(
    typeof window === "undefined" ? undefined : window.location.hostname,
  );
  return (
    <>
      <SettingsSection title="Threads">
        <div className="space-y-5">
          <SettingsWithControl
            label={NAVIGATE_TO_THREAD_AFTER_CREATE_SETTING_LABEL}
          >
            <Switch
              checked={navigateToThreadAfterCreate}
              onCheckedChange={onNavigateToThreadAfterCreateChange}
              aria-label={NAVIGATE_TO_THREAD_AFTER_CREATE_SETTING_LABEL}
            />
          </SettingsWithControl>

          <SettingsWithControl
            label={FOLLOW_UP_BEHAVIOR_SETTING_LABEL}
            description="What Enter does in the prompt box while the thread runs."
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
                  disabled={generalSettingsDisabled}
                  aria-label={FOLLOW_UP_BEHAVIOR_SETTING_LABEL}
                >
                  {steerActiveThreadOnEnter ? "Steer" : "Queue"}
                  <Icon
                    name="ChevronDown"
                    className="size-3.5 text-muted-foreground"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className={cn(SETTINGS_DROPDOWN_CONTENT_CLASS, "max-w-72")}
              >
                {FOLLOW_UP_BEHAVIOR_OPTIONS.map((option) => (
                  <DropdownMenuItem
                    key={option.label}
                    className="items-start"
                    onSelect={() =>
                      onSteerActiveThreadOnEnterChange(option.steerOnEnter)
                    }
                  >
                    <span className="min-w-0">
                      <span className="block">{option.label}</span>
                      <span className="block text-2xs leading-snug text-subtle-foreground">
                        {option.description}
                      </span>
                    </span>
                    <Icon
                      name="Check"
                      className={cn(
                        "ml-auto",
                        steerActiveThreadOnEnter !== option.steerOnEnter &&
                          "opacity-0",
                        COARSE_POINTER_ICON_SIZE_CLASS,
                      )}
                    />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </SettingsWithControl>

          {desktopQuitConfirmationAvailable ? (
            <SettingsWithControl
              label="Ask before quitting"
              description="Ask first when quitting the desktop app would stop agents working on this computer's bb server. Shown only while this window uses that server."
            >
              <Switch
                checked={confirmDesktopQuit}
                disabled={generalSettingsDisabled}
                onCheckedChange={onConfirmDesktopQuitChange}
                aria-label="Ask before quitting"
              />
            </SettingsWithControl>
          ) : null}

          <SettingsWithControl
            label="Thread archive confirmation"
            description="Ask before archiving a thread with unarchived child threads."
          >
            <Switch
              checked={confirmThreadArchive}
              disabled={generalSettingsDisabled}
              onCheckedChange={onConfirmThreadArchiveChange}
              aria-label="Thread archive confirmation"
            />
          </SettingsWithControl>

          <SettingsWithControl
            label="Show messages from before a context clear"
            description="Earlier messages stay in the thread for you to read. The agent doesn't see them."
          >
            <Switch
              checked={keepHistoryAfterContextClear}
              disabled={generalSettingsDisabled}
              onCheckedChange={onKeepHistoryAfterContextClearChange}
              aria-label="Show messages from before a context clear"
            />
          </SettingsWithControl>

          <SettingsWithControl
            label="Resume interrupted threads after a restart"
            description="Resume threads interrupted by an update, crash or restart, and tell the agent what was cut off. Queued messages send afterward."
          >
            <Switch
              checked={resumeThreadsAfterRestart}
              disabled={generalSettingsDisabled}
              onCheckedChange={onResumeThreadsAfterRestartChange}
              aria-label="Resume interrupted threads after a restart"
            />
          </SettingsWithControl>

          <SettingsWithControl
            label="Summarize shell commands"
            description="Show short summaries for commands that read, list, or search files. Turn off to show command text and let you expand each command to view its output."
          >
            <Switch
              checked={summarizeShellCommands}
              disabled={generalSettingsDisabled}
              onCheckedChange={onSummarizeShellCommandsChange}
              aria-label="Summarize shell commands"
            />
          </SettingsWithControl>
        </div>
      </SettingsSection>
      <SettingsSection title="Links">
        <div className="space-y-5">
          {desktopBrowserAvailable ? (
            <SettingsWithControl
              label={IN_APP_BROWSER_LINK_SETTING_LABEL}
              description="Open web links inside bb."
            >
              <Switch
                checked={openLinksInAppBrowser}
                onCheckedChange={onOpenLinksInAppBrowserChange}
                aria-label={IN_APP_BROWSER_LINK_SETTING_LABEL}
              />
            </SettingsWithControl>
          ) : null}

          {localhostRewriteDescription !== null ? (
            <SettingsWithControl
              label={REWRITE_LOCALHOST_LINKS_SETTING_LABEL}
              description={
                <span className="break-words [overflow-wrap:anywhere]">
                  {localhostRewriteDescription}
                </span>
              }
            >
              <Switch
                checked={rewriteLocalhostLinks}
                onCheckedChange={onRewriteLocalhostLinksChange}
                aria-label={REWRITE_LOCALHOST_LINKS_SETTING_LABEL}
              />
            </SettingsWithControl>
          ) : null}
          <ApplicationLinkApprovalsSettings />
        </div>
      </SettingsSection>
      <SettingsSection title="Terminals">
        <SettingsWithControl
          label="Copy on select"
          description="Automatically copy selected terminal text and show a notification. Does not affect text elsewhere in the app. Linux middle-click paste uses the primary selection independently."
        >
          <Switch
            checked={terminalCopyOnSelect}
            disabled={generalSettingsDisabled}
            onCheckedChange={onTerminalCopyOnSelectChange}
            aria-label="Copy on select"
          />
        </SettingsWithControl>
      </SettingsSection>
      <SettingsSection title="Git">
        <div className="space-y-5">
          <ManagedBranchPrefixSetting
            value={managedBranchPrefix}
            disabled={generalSettingsDisabled}
            onChange={onManagedBranchPrefixChange}
          />
        </div>
      </SettingsSection>
    </>
  );
}

export function PrivacySettingsSection({
  disabled,
  enabled,
  onEnabledChange,
  streamerMode,
  onStreamerModeChange,
  telemetryEnabled,
  onTelemetryEnabledChange,
}: PrivacySettingsSectionProps) {
  return (
    <SettingsSection title="Privacy & diagnostics">
      <div className="space-y-5">
        <SettingsWithControl
          label={STREAMER_MODE_SETTING_LABEL}
          description="Hide the custom models from config.json in every model picker, so a screen share does not show them."
        >
          <Switch
            checked={streamerMode}
            disabled={disabled}
            onCheckedChange={onStreamerModeChange}
            aria-label={STREAMER_MODE_SETTING_LABEL}
          />
        </SettingsWithControl>

        <SettingsWithControl
          label="Share anonymous usage data"
          description="Send anonymous usage data, such as app starts, setup progress and feature use, to help improve bb. Turning this off takes effect immediately for this server."
        >
          <Switch
            checked={telemetryEnabled}
            disabled={disabled}
            onCheckedChange={onTelemetryEnabledChange}
            aria-label="Share anonymous usage data"
          />
        </SettingsWithControl>

        <SettingsWithControl
          label={DIAGNOSTIC_EVENTS_SETTING_LABEL}
          description="Show provider environment resolution and unhandled provider events for troubleshooting."
        >
          <Switch
            checked={enabled}
            disabled={disabled}
            onCheckedChange={onEnabledChange}
            aria-label={DIAGNOSTIC_EVENTS_SETTING_LABEL}
          />
        </SettingsWithControl>
      </div>
    </SettingsSection>
  );
}

const EXPERIMENT_DEFINITIONS: Record<
  ExperimentKey,
  { label: string; description: string }
> = {
  compactExpiredCache: {
    label: "Compact before resuming expired sessions",
    description:
      "When an idle thread holds at least 100k tokens and its prompt cache has expired, the composer offers to compact before your next send. Works with supported providers (e.g. Claude Code, Pi).",
  },
  performanceDiagnostics: {
    label: "Server performance diagnostics",
    description:
      "Collect CPU profiles and detailed performance logs while the server was launched with --perf-diagnostics. Turning this off stops collection; saved profiles remain.",
  },
  pluginUpdates: {
    label: "Plugin updates",
    description:
      "List plugins with updates on the Updates page, update them one by one or all at once, and count them in the sidebar updates badge.",
  },
  serverRoutes: {
    label: "Multiple server routes and device sign-in",
    description:
      "Machines learn every route in Settings → Machines (such as bb connect, Tailscale, the local network or your own address) and connect over the highest one in your order that answers. Adds Settings → Devices, where you sign in other browsers, phones and computers and can require sign-in, which the Local network route needs. Turning this off also turns off Require sign-in.",
  },
  inlineVisEmbedAssets: {
    label: "Show images in remote inline visualizations",
    description:
      "Inline visualizations of HTML files carry the images, stylesheets, scripts and media they reference, so those load when you use bb through bb connect. A page with many or large files takes longer to appear.",
  },
  replyToThreads: {
    label: "Reply to several threads",
    description:
      "Select threads in the sidebar and choose Reply to N threads to send one follow-up to all of them from a single composer. Threads that are working queue it or take it now, following your follow-up setting.",
  },
  bbHarness: {
    label: "bb harness",
    description:
      "An agent that runs inside the bb server and reaches your machines through its tools, so a thread needs no project and no machine to start. Adds bb harness to the model picker; sign in to a model provider under Settings → Plugins → bb harness. While this is off, bb harness threads can be read but not continued.",
  },
  mcpGateway: {
    label: "MCP connections",
    description:
      "Connect an MCP server to bb once and its tools are there for agents. Manage connections with bb mcp-gateway; header values such as API keys are stored encrypted on this server and are never shown again.",
  },
  reasoningSlider: {
    label: "Reasoning slider",
    description:
      "Adjust reasoning in the model picker with a stepped slider. Tap the level name for the full list. Providers with custom choices keep the list.",
  },
  sidebarPagination: {
    label: "Sidebar pagination",
    description:
      "Load the Custom thread list in pages on desktop and mobile when using default sorting and grouping. Pinned threads are always shown.",
  },
  serverMove: {
    label: "Server move",
    description:
      "Move the bb server to another machine from Settings → Machines, and export or import server data with bb server.",
  },
};
export function visibleExperimentKeys(
  performanceDiagnosticsAvailable: boolean,
): ExperimentKey[] {
  return experimentKeys.filter(
    (experimentKey) =>
      experimentKey !== "performanceDiagnostics" ||
      performanceDiagnosticsAvailable,
  );
}

const EARLY_ADOPTER_LABEL = "Early adopter";

export function ExperimentsSettingsSection({
  performanceDiagnosticsAvailable,
  disabled,
  earlyAdopter,
  onEarlyAdopterChange,
  experiments,
  onExperimentChange,
}: ExperimentsSettingsSectionProps) {
  return (
    <>
      <SettingsSection
        banner={
          <section
            data-settings-anchor={EARLY_ADOPTER_LABEL}
            aria-label={EARLY_ADOPTER_LABEL}
            className="flex scroll-mt-4 items-start gap-3 rounded-lg border border-border bg-accent px-4 py-3.5"
          >
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background">
              <Icon
                name="Beaker"
                className="size-4 text-foreground"
                aria-hidden
              />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-foreground">
                Become an early adopter
              </h3>
              <p className="mt-0.5 text-xs leading-snug text-subtle-foreground">
                Get new experiments turned on by default sooner and help us try
                out features before they reach everyone. Turn this off anytime;
                experiments you switch yourself keep your choice.
              </p>
            </div>
            <Switch
              checked={earlyAdopter}
              disabled={disabled}
              onCheckedChange={onEarlyAdopterChange}
              aria-label={EARLY_ADOPTER_LABEL}
            />
          </section>
        }
      >
        <div className="space-y-5">
          {visibleExperimentKeys(performanceDiagnosticsAvailable).map(
            (experimentKey) => {
              const definition = EXPERIMENT_DEFINITIONS[experimentKey];
              return (
                <SettingsWithControl
                  key={experimentKey}
                  label={definition.label}
                  labelBadge={
                    earlyAdopterExperiments[experimentKey]
                      ? EARLY_ADOPTER_LABEL
                      : undefined
                  }
                  description={definition.description}
                >
                  <Switch
                    checked={experiments[experimentKey]}
                    disabled={disabled}
                    onCheckedChange={(enabled) =>
                      onExperimentChange(experimentKey, enabled)
                    }
                    aria-label={definition.label}
                  />
                </SettingsWithControl>
              );
            },
          )}
        </div>
      </SettingsSection>
    </>
  );
}

export function SettingsView() {
  const openNewThread = useOpenNewThread();
  const themePreference = useThemePreference();
  const systemConfigQuery = useSystemConfig();
  const { hasDaemon, hasDaemonPending } = useHostDaemon();
  const {
    accessState,
    isLoading: accessStatePending,
    requestAccess,
  } = useLocalHostDaemonAccess();
  const localOpenTargetAccessPending = accessStatePending || hasDaemonPending;
  const shownLocalOpenTargetAccess = useSettledLocalOpenTargetAccess({
    accessState,
    hasDaemon,
    pending: localOpenTargetAccessPending,
  });
  const { isLoading: workspaceOpenTargetsLoading, workspaceOpenTargets } =
    useWorkspaceOpenTargets({
      enabled: hasDaemon,
    });
  const [directoryTargetId, setDirectoryTargetId] =
    useWorkspaceOpenTargetPreference(workspaceOpenTargets);
  const [fileTargetId, setFileTargetId] =
    useFileOpenTargetPreference(workspaceOpenTargets);
  const [openLinksInAppBrowser, setOpenLinksInAppBrowser] =
    useOpenLinksInAppBrowserPreference();
  const [rewriteLocalhostLinks, setRewriteLocalhostLinks] =
    useRewriteLocalhostLinksPreference();
  const [navigateToThreadAfterCreate, setNavigateToThreadAfterCreate] =
    useNavigateToThreadAfterCreatePreference();
  const [desktopBrowserAvailable] = useState(isDesktopBrowserAvailable);
  const desktopQuitConfirmationAvailable = useIsDesktopLocalServerActive();
  const experiments = systemConfigQuery.data?.experiments ?? defaultExperiments;
  const updateExperimentsMutation = useUpdateExperiments();
  const generalSettings =
    systemConfigQuery.data?.generalSettings ?? defaultAppSettings;
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();
  const appearance = systemConfigQuery.data?.appearance ?? defaultAppTheme;
  const updateAppearanceMutation = useUpdateAppearance();
  const appThemePreview = useAppThemePreview();
  const location = useLocation();
  const { activePluginId, activeSection, hasUnknownSection } =
    useSettingsNavState();
  useRevealSettingsSearchTarget();
  if (hasUnknownSection) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }
  if (
    activeSection === "devices" &&
    systemConfigQuery.data?.experiments.serverRoutes === false
  ) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }

  if (activeSection === "plugins") {
    const pluginId = matchPath(SETTINGS_PLUGIN_ROUTE_PATH, location.pathname)
      ?.params.pluginId;
    return (
      <div className="-mx-4 -mt-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-mx-5 md:-mt-5">
        {pluginId ? (
          <PluginDetailPaneView pluginId={pluginId} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col pt-4 md:pt-5">
            <PluginsOverview mode="installed" />
          </div>
        )}
      </div>
    );
  }

  let content: ReactNode = null;
  if (activePluginId !== null) {
    content = <PluginSettingsPage pluginId={activePluginId} />;
  } else if (activeSection === "providers") {
    content = (
      <ProvidersSettingsSection
        disabled={systemConfigQuery.data === undefined}
        generalSettings={generalSettings}
        onGeneralSettingsChange={(next) =>
          updateGeneralSettingsMutation.mutateAsync(next).catch(() => undefined)
        }
      />
    );
  } else if (activeSection === "ai-services") {
    content = <AiServicesSettingsSection />;
  } else if (activeSection === "appearance") {
    content = (
      <AppearanceSettingsSection
        appearance={appearance}
        appearanceDisabled={
          systemConfigQuery.data === undefined ||
          updateAppearanceMutation.isPending
        }
        customThemes={systemConfigQuery.data?.customThemes ?? []}
        pluginThemes={systemConfigQuery.data?.pluginThemes ?? []}
        faviconColor={appearance.faviconColor}
        themePreference={themePreference}
        onAppearanceThemeChange={(themeId) =>
          updateAppearanceMutation.mutate(
            {
              themeId,
              faviconColor: appearance.faviconColor,
            },
            { onError: () => appThemePreview.previewTheme(null) },
          )
        }
        onAppearanceThemePrefetch={appThemePreview.prefetchThemes}
        onAppearanceThemePreview={appThemePreview.previewTheme}
        onCreatePalette={() =>
          openNewThread({
            focusPrompt: true,
            initialPrompt: CREATE_CUSTOM_PALETTE_PROMPT,
          })
        }
        onFaviconColorChange={(faviconColor) =>
          updateAppearanceMutation.mutate({
            themeId: appearance.themeId,
            faviconColor,
          })
        }
        onThemePreferenceChange={setPreferredTheme}
      />
    );
  } else if (activeSection === "keyboard") {
    content = <KeyboardSettingsSection />;
  } else if (activeSection === "browser") {
    content = <BrowserSettingsSection />;
  } else if (activeSection === "files") {
    content = (
      <>
        <LocalOpenTargetSettingsSection
          accessState={shownLocalOpenTargetAccess.accessState}
          directoryTargetId={directoryTargetId}
          fileTargetId={fileTargetId}
          hasDaemon={shownLocalOpenTargetAccess.hasDaemon}
          isLoading={
            localOpenTargetAccessPending || workspaceOpenTargetsLoading
          }
          onDirectoryTargetChange={setDirectoryTargetId}
          onFileTargetChange={setFileTargetId}
          onRequestAccess={requestAccess}
          targets={workspaceOpenTargets}
        />
        <FileOpenerChoicesSection />
      </>
    );
  } else if (activeSection === "projects") {
    content = <ProjectsSettingsSection />;
  } else if (activeSection === "machines") {
    content = <MachinesSettingsPage />;
  } else if (activeSection === "environment-variables") {
    content = <MachineEnvironmentSettings />;
  } else if (activeSection === "updates") {
    content = <UpdatesSettingsSection />;
  } else if (activeSection === "mobile") {
    content = <MobileAppSection />;
  } else if (activeSection === "devices") {
    content = <DevicesSettingsSection />;
  } else if (activeSection === "experiments") {
    content = (
      <ExperimentsSettingsSection
        disabled={systemConfigQuery.data === undefined}
        earlyAdopter={generalSettings.earlyAdopter}
        onEarlyAdopterChange={(enabled) =>
          updateGeneralSettingsMutation.mutate({ earlyAdopter: enabled })
        }
        experiments={experiments}
        performanceDiagnosticsAvailable={
          systemConfigQuery.data?.performanceDiagnosticsAvailable ?? false
        }
        onExperimentChange={(key, enabled) =>
          updateExperimentsMutation.mutate({ [key]: enabled })
        }
      />
    );
  } else if (activeSection === "marketplaces") {
    content = <MarketplacesSettingsSection />;
  } else if (activeSection === "community") {
    content = (
      <CommunitySettingsSection
        setupGuideDisabled={systemConfigQuery.data === undefined}
        onReplaySetupGuide={() =>
          updateGeneralSettingsMutation.mutate({
            ...generalSettings,
            onboardingCompletedAt: null,
          })
        }
      />
    );
  } else if (activeSection === "archived") {
    content = <ArchivedThreadsSettingsSection />;
  } else {
    content = (
      <>
        <GeneralSettingsSection
          confirmDesktopQuit={generalSettings.confirmDesktopQuit}
          desktopQuitConfirmationAvailable={desktopQuitConfirmationAvailable}
          onConfirmDesktopQuitChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              confirmDesktopQuit: enabled,
            })
          }
          confirmThreadArchive={generalSettings.confirmThreadArchive}
          onConfirmThreadArchiveChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              confirmThreadArchive: enabled,
            })
          }
          keepHistoryAfterContextClear={
            generalSettings.keepHistoryAfterContextClear
          }
          onKeepHistoryAfterContextClearChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              ...generalSettings,
              keepHistoryAfterContextClear: enabled,
            })
          }
          resumeThreadsAfterRestart={generalSettings.resumeThreadsAfterRestart}
          onResumeThreadsAfterRestartChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              resumeThreadsAfterRestart: enabled,
            })
          }
          summarizeShellCommands={generalSettings.summarizeShellCommands}
          onSummarizeShellCommandsChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              summarizeShellCommands: enabled,
            })
          }
          desktopBrowserAvailable={desktopBrowserAvailable}
          generalSettingsDisabled={systemConfigQuery.data === undefined}
          managedBranchPrefix={generalSettings.managedBranchPrefix}
          onManagedBranchPrefixChange={async (prefix) => {
            await updateGeneralSettingsMutation.mutateAsync({
              managedBranchPrefix: prefix,
            });
          }}
          navigateToThreadAfterCreate={navigateToThreadAfterCreate}
          openLinksInAppBrowser={openLinksInAppBrowser}
          rewriteLocalhostLinks={rewriteLocalhostLinks}
          steerActiveThreadOnEnter={generalSettings.steerActiveThreadOnEnter}
          terminalCopyOnSelect={generalSettings.terminalCopyOnSelect}
          onTerminalCopyOnSelectChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              ...generalSettings,
              terminalCopyOnSelect: enabled,
            })
          }
          onNavigateToThreadAfterCreateChange={setNavigateToThreadAfterCreate}
          onOpenLinksInAppBrowserChange={setOpenLinksInAppBrowser}
          onRewriteLocalhostLinksChange={setRewriteLocalhostLinks}
          onSteerActiveThreadOnEnterChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              steerActiveThreadOnEnter: enabled,
            })
          }
        />
        <CliCommandSettingsSection />
        <CliSkillsSettingsSection />
        <VoiceInputSettingsSection />
        <PrivacySettingsSection
          telemetryEnabled={generalSettings.telemetryEnabled}
          onTelemetryEnabledChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              telemetryEnabled: enabled,
            })
          }
          streamerMode={generalSettings.streamerMode}
          onStreamerModeChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              streamerMode: enabled,
            })
          }
          enabled={generalSettings.showDiagnosticEvents}
          disabled={systemConfigQuery.data === undefined}
          onEnabledChange={(enabled) =>
            updateGeneralSettingsMutation.mutate({
              showDiagnosticEvents: enabled,
            })
          }
        />
      </>
    );
  }

  return (
    <PageShell contentClassName="pt-4 md:pt-5">
      <div className="mx-auto w-full max-w-3xl pb-10">
        {activeSection === null || settingsPageOwnsHeader(activeSection) ? (
          content
        ) : (
          <SettingsPage section={activeSection}>{content}</SettingsPage>
        )}
      </div>
    </PageShell>
  );
}

function MachinesSettingsPage() {
  const machinesReady = useMachinesSettingsReady();
  const [, showAccess] = useTopDownReveal([
    { key: "machines", ready: machinesReady },
    { key: "machine-access", ready: true },
  ]);
  return (
    <MachinesSettingsSection>
      {showAccess ? <MachineAccessSettings /> : null}
    </MachinesSettingsSection>
  );
}
