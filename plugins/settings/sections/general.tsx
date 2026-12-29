import { useState, type ReactNode } from "react";
import {
  defaultAppSettings,
  managedBranchPrefixSchema,
  type AppSettings,
} from "@bb/domain";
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
  SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS,
  SETTINGS_DROPDOWN_CONTENT_CLASS,
} from "@bb/shared-ui/settings-dropdown";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { Switch } from "@bb/shared-ui/switch";
import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import { useSystemConfig, useUpdateGeneralSettings } from "../shared/config";
import { withQueries } from "../shared/queries";
import { AppLinksSetting } from "./app-links";
import { CliCommandSettingsSection } from "./cli-command";
import { CliSkillsSettingsSection } from "./cli-skills";
import { useAsksBeforeQuitting } from "./general-visibility";
import { localhostLinkRewriteDescription } from "./localhost-link-rewrite";
import { VoiceInputSettingsSection } from "./voice-input";

export interface GeneralSectionProps {
  settings: AppSettings;
  locked: boolean;
  onChange: (patch: Partial<AppSettings>) => void;
}

interface SwitchSettingProps {
  label: string;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
}

function SwitchSetting({
  label,
  description,
  checked,
  disabled,
  onChange,
}: SwitchSettingProps) {
  return (
    <SettingsWithControl label={label} description={description}>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label={label}
      />
    </SettingsWithControl>
  );
}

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

function FollowUpSetting({
  locked,
  onChange,
  steers,
}: {
  locked: boolean;
  onChange: (steers: boolean) => void;
  steers: boolean;
}) {
  const label = "Default thread followup behavior";
  return (
    <SettingsWithControl
      label={label}
      description="What Enter does in the prompt box while the thread runs."
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className={SETTINGS_COMPACT_DROPDOWN_TRIGGER_CLASS}
            disabled={locked}
            aria-label={label}
          >
            {steers ? "Steer" : "Queue"}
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
              onSelect={() => onChange(option.steerOnEnter)}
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
                  steers !== option.steerOnEnter && "opacity-0",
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

export function ThreadsSection({
  settings,
  locked,
  onChange,
  asksBeforeQuitting,
  goesToNewThread,
  onGoToNewThreadChange,
}: GeneralSectionProps & {
  asksBeforeQuitting: boolean;
  goesToNewThread: boolean;
  onGoToNewThreadChange: (enabled: boolean) => void;
}) {
  return (
    <SettingsSection title="Threads">
      <div className="space-y-5">
        <SwitchSetting
          label="Navigate to threads on creation"
          checked={goesToNewThread}
          onChange={onGoToNewThreadChange}
        />
        <FollowUpSetting
          locked={locked}
          steers={settings.steerActiveThreadOnEnter}
          onChange={(steerActiveThreadOnEnter) =>
            onChange({ steerActiveThreadOnEnter })
          }
        />
        {asksBeforeQuitting ? (
          <SwitchSetting
            label="Ask before quitting"
            description="Ask first when quitting the desktop app would stop agents working on this computer's bb server. Shown only while this window uses that server."
            checked={settings.confirmDesktopQuit}
            disabled={locked}
            onChange={(confirmDesktopQuit) => onChange({ confirmDesktopQuit })}
          />
        ) : null}
        <SwitchSetting
          label="Thread archive confirmation"
          description="Ask before archiving a thread with unarchived child threads."
          checked={settings.confirmThreadArchive}
          disabled={locked}
          onChange={(confirmThreadArchive) =>
            onChange({ confirmThreadArchive })
          }
        />
        <SwitchSetting
          label="Show messages from before a context clear"
          description="Earlier messages stay in the thread for you to read. The agent doesn't see them."
          checked={settings.keepHistoryAfterContextClear}
          disabled={locked}
          onChange={(keepHistoryAfterContextClear) =>
            onChange({ keepHistoryAfterContextClear })
          }
        />
        <SwitchSetting
          label="Resume interrupted threads after a restart"
          description="Resume threads interrupted by an update, crash or restart, and tell the agent what was cut off. Queued messages send afterward."
          checked={settings.resumeThreadsAfterRestart}
          disabled={locked}
          onChange={(resumeThreadsAfterRestart) =>
            onChange({ resumeThreadsAfterRestart })
          }
        />
        <SwitchSetting
          label="Summarize shell commands"
          description="Show short summaries for commands that read, list, or search files. Turn off to show command text and let you expand each command to view its output."
          checked={settings.summarizeShellCommands}
          disabled={locked}
          onChange={(summarizeShellCommands) =>
            onChange({ summarizeShellCommands })
          }
        />
      </div>
    </SettingsSection>
  );
}

export function LinksSection({
  hasAppBrowser,
  opensInAppBrowser,
  onOpenInAppBrowserChange,
  rewriteDescription,
  rewritesLocalhost,
  onRewriteLocalhostChange,
  children,
}: {
  hasAppBrowser: boolean;
  opensInAppBrowser: boolean;
  onOpenInAppBrowserChange: (enabled: boolean) => void;
  rewriteDescription: string | null;
  rewritesLocalhost: boolean;
  onRewriteLocalhostChange: (enabled: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <SettingsSection title="Links">
      <div className="space-y-5">
        {hasAppBrowser ? (
          <SwitchSetting
            label="Open links in the in-app browser"
            description="Open web links inside bb."
            checked={opensInAppBrowser}
            onChange={onOpenInAppBrowserChange}
          />
        ) : null}
        {rewriteDescription !== null ? (
          <SwitchSetting
            label="Rewrite localhost links"
            description={
              <span className="break-words [overflow-wrap:anywhere]">
                {rewriteDescription}
              </span>
            }
            checked={rewritesLocalhost}
            onChange={onRewriteLocalhostChange}
          />
        ) : null}
        {children}
      </div>
    </SettingsSection>
  );
}

export function TerminalsSection({
  settings,
  locked,
  onChange,
}: GeneralSectionProps) {
  return (
    <SettingsSection title="Terminals">
      <SwitchSetting
        label="Copy on select"
        description="Automatically copy selected terminal text and show a notification. Does not affect text elsewhere in the app. Linux middle-click paste uses the primary selection independently."
        checked={settings.terminalCopyOnSelect}
        disabled={locked}
        onChange={(terminalCopyOnSelect) => onChange({ terminalCopyOnSelect })}
      />
    </SettingsSection>
  );
}

const MANAGED_BRANCH_PREFIX_SETTING_LABEL = "New branch prefix";

const MANAGED_BRANCH_PREFIX_EXAMPLE_SLUG = "fix-login-flow-thr_ab12cd34ef";

interface ManagedBranchPrefixSettingProps {
  disabled: boolean;
  onChange: (prefix: string) => void;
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
    if (draft !== value) onChange(draft);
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

export function GitSection({
  settings,
  locked,
  onChange,
}: GeneralSectionProps) {
  return (
    <SettingsSection title="Git">
      <div className="space-y-5">
        <ManagedBranchPrefixSetting
          value={settings.managedBranchPrefix}
          disabled={locked}
          onChange={(managedBranchPrefix) => onChange({ managedBranchPrefix })}
        />
      </div>
    </SettingsSection>
  );
}

export function PrivacySection({
  settings,
  locked,
  onChange,
}: GeneralSectionProps) {
  return (
    <SettingsSection title="Privacy & diagnostics">
      <div className="space-y-5">
        <SwitchSetting
          label="Streamer mode"
          description="Hide the custom models from config.json in every model picker, so a screen share does not show them."
          checked={settings.streamerMode}
          disabled={locked}
          onChange={(streamerMode) => onChange({ streamerMode })}
        />
        <SwitchSetting
          label="Share anonymous usage data"
          description="Send anonymous usage data, such as app starts, setup progress and feature use, to help improve bb. Turning this off takes effect immediately for this server."
          checked={settings.telemetryEnabled}
          disabled={locked}
          onChange={(telemetryEnabled) => onChange({ telemetryEnabled })}
        />
        <SwitchSetting
          label="Show diagnostic events"
          description="Show provider environment resolution and unhandled provider events for troubleshooting."
          checked={settings.showDiagnosticEvents}
          disabled={locked}
          onChange={(showDiagnosticEvents) =>
            onChange({ showDiagnosticEvents })
          }
        />
      </div>
    </SettingsSection>
  );
}

function GeneralSettings() {
  const config = useSystemConfig();
  const local = useService(LocalSettings);
  const updateGeneralSettings = useUpdateGeneralSettings();
  const memberIsLooking = useObserve(local.isMember.observe()).data;
  const shared: GeneralSectionProps = {
    settings: config?.generalSettings ?? defaultAppSettings,
    locked: memberIsLooking || config === null,
    onChange: (patch) => void updateGeneralSettings(patch),
  };
  return (
    <>
      <ThreadsSection
        {...shared}
        asksBeforeQuitting={useAsksBeforeQuitting()}
        goesToNewThread={useObserve(local.goToNewThread.observe()).data}
        onGoToNewThreadChange={local.goToNewThread.set}
      />
      <LinksSection
        hasAppBrowser={local.hasAppBrowser}
        opensInAppBrowser={
          useObserve(local.openLinksInAppBrowser.observe()).data
        }
        onOpenInAppBrowserChange={local.openLinksInAppBrowser.set}
        rewriteDescription={localhostLinkRewriteDescription(
          window.location.hostname,
        )}
        rewritesLocalhost={
          useObserve(local.rewriteLocalhostLinks.observe()).data
        }
        onRewriteLocalhostChange={local.rewriteLocalhostLinks.set}
      >
        <AppLinksSetting />
      </LinksSection>
      <TerminalsSection {...shared} />
      <GitSection {...shared} />
      {memberIsLooking ? null : (
        <>
          <CliCommandSettingsSection />
          <CliSkillsSettingsSection />
        </>
      )}
      <VoiceInputSettingsSection />
      <PrivacySection {...shared} />
    </>
  );
}

export default withQueries(GeneralSettings);
