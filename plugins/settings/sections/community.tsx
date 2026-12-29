import { Button } from "@bb/shared-ui/button";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { useSystemConfig, useUpdateGeneralSettings } from "../shared/config";

const BUG_REPORT_NEW_ISSUE_URL = "https://github.com/get-bb/bb/issues/new";
const DISCORD_INVITE_URL = "https://discord.gg/kvBU6tJhcJ";
const GITHUB_REPO_URL = "https://github.com/get-bb/bb";

interface CommunityLinkRowProps {
  description: string;
  href: string;
  icon: IconName;
  iconClassName?: string;
  label: string;
  openLabel: string;
}

function CommunityLinkRow({
  description,
  href,
  icon,
  iconClassName,
  label,
  openLabel,
}: CommunityLinkRowProps) {
  const navigate = useService(Navigate);
  return (
    <SettingsWithControl label={label} description={description}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 gap-1.5 px-2.5 text-xs"
        aria-label={openLabel}
        onClick={() => {
          navigate.openUrl(href);
        }}
      >
        <Icon name={icon} className={cn("size-3.5 shrink-0", iconClassName)} />
        {openLabel}
        <Icon
          name="ExternalLink"
          className="size-3 shrink-0 text-muted-foreground"
        />
      </Button>
    </SettingsWithControl>
  );
}

interface CommunitySettingsSectionProps {
  onReplaySetupGuide: () => void;
  setupGuideDisabled: boolean;
}

export function CommunitySettingsSection({
  onReplaySetupGuide,
  setupGuideDisabled,
}: CommunitySettingsSectionProps) {
  return (
    <>
      <SettingsSection title="Help">
        <div className="space-y-5">
          <SettingsWithControl
            label="Setup guide"
            description="Walk through connecting an agent, adding projects, plugins, and devices again."
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={setupGuideDisabled}
              onClick={onReplaySetupGuide}
            >
              Show setup guide
            </Button>
          </SettingsWithControl>
          <CommunityLinkRow
            label="Report a bug"
            description="Open a GitHub issue to report a bug or request a feature."
            href={BUG_REPORT_NEW_ISSUE_URL}
            icon="Bug"
            openLabel="Report a bug"
          />
        </div>
      </SettingsSection>
      <SettingsSection title="Community">
        <div className="space-y-5">
          <CommunityLinkRow
            label="Discord"
            description="Join the server for support, feedback, and announcements."
            href={DISCORD_INVITE_URL}
            icon="DiscordLogo"
            iconClassName="text-brand-discord"
            openLabel="Join Discord"
          />
          <CommunityLinkRow
            label="GitHub"
            description="Source code, issues, and releases for the bb project."
            href={GITHUB_REPO_URL}
            icon="GithubLogo"
            openLabel="View on GitHub"
          />
        </div>
      </SettingsSection>
    </>
  );
}

export default function CommunitySettings() {
  const disabled = useSystemConfig() === null;
  const updateGeneralSettings = useUpdateGeneralSettings();
  return (
    <CommunitySettingsSection
      setupGuideDisabled={disabled}
      onReplaySetupGuide={() => {
        void updateGeneralSettings({ onboardingCompletedAt: null });
      }}
    />
  );
}
