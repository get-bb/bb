import { useState } from "react";
import { defaultAppSettings, managedBranchPrefixSchema } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { Switch } from "@bb/shared-ui/switch";
import { ApplicationLinkApprovalsSettings } from "@/components/settings/ApplicationLinkApprovalsSettings";
import { CliCommandSettingsSection } from "@/components/settings/CliCommandSettingsSection";
import { CliSkillsSettingsSection } from "@/components/settings/CliSkillsSettingsSection";
import { VoiceInputSettingsSection } from "@/components/settings/VoiceInputSettingsSection";
import {
  SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS,
  SETTINGS_DROPDOWN_CONTENT_CLASS,
} from "@/components/settings/settings-dropdown";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useIsMember } from "@/lib/membership";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useIsDesktopLocalServerActive } from "@/hooks/useServerChoices";
import { isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { useOpenLinksInAppBrowserPreference } from "@/lib/in-app-browser-link-preference";
import { localhostLinkRewriteDescription } from "@/lib/localhost-link-rewrite-description";
import { useRewriteLocalhostLinksPreference } from "@/lib/localhost-link-rewrite-preference";
import { useNavigateToThreadAfterCreatePreference } from "@/lib/root-compose-create-preference";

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
                  className={SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS}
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

export function GeneralSettings() {
  const systemConfigQuery = useSystemConfig();
  const generalSettings =
    systemConfigQuery.data?.generalSettings ?? defaultAppSettings;
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();
  const isMember = useIsMember();
  const locked = isMember || systemConfigQuery.data === undefined;
  const [openLinksInAppBrowser, setOpenLinksInAppBrowser] =
    useOpenLinksInAppBrowserPreference();
  const [rewriteLocalhostLinks, setRewriteLocalhostLinks] =
    useRewriteLocalhostLinksPreference();
  const [navigateToThreadAfterCreate, setNavigateToThreadAfterCreate] =
    useNavigateToThreadAfterCreatePreference();
  const [desktopBrowserAvailable] = useState(isDesktopBrowserAvailable);
  const desktopQuitConfirmationAvailable = useIsDesktopLocalServerActive();
  return (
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
        generalSettingsDisabled={locked}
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
      {isMember ? null : (
        <>
          <CliCommandSettingsSection />
          <CliSkillsSettingsSection />
        </>
      )}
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
        disabled={locked}
        onEnabledChange={(enabled) =>
          updateGeneralSettingsMutation.mutate({
            showDiagnosticEvents: enabled,
          })
        }
      />
    </>
  );
}
