import type { ReactNode } from "react";
import { PageHeaderActions } from "@/components/layout/page-header-actions";
import { PLUGINS_INSTALLED_DESCRIPTION } from "@/components/plugin/plugins-collection-copy";
import type { SettingsSectionId } from "./settings-sections";

const SETTINGS_PAGE_DESCRIPTIONS: Record<SettingsSectionId, string | null> = {
  general: null,
  appearance: null,
  keyboard: null,
  browser: null,
  files: null,
  providers: null,
  "ai-services":
    "Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected.",
  "environment-variables": null,
  projects: null,
  archived: null,
  machines: null,
  devices: "Sign in other browsers, phones and computers to this bb.",
  mobile: null,
  updates: null,
  experiments: null,
  community: null,
  plugins: PLUGINS_INSTALLED_DESCRIPTION,
  marketplaces: null,
};

function getSettingsPageDescription(id: SettingsSectionId): string | null {
  return SETTINGS_PAGE_DESCRIPTIONS[id];
}

interface SettingsPageProps {
  action?: ReactNode;
  children: ReactNode;
  section: SettingsSectionId;
}

export function SettingsPage({ action, children, section }: SettingsPageProps) {
  const description = getSettingsPageDescription(section);
  return (
    <div className="space-y-6">
      {action === undefined ? null : (
        <PageHeaderActions>{action}</PageHeaderActions>
      )}
      {description === null ? null : (
        <p className="text-sm leading-5 text-muted-foreground">{description}</p>
      )}
      <div className="space-y-8">{children}</div>
    </div>
  );
}

export function settingsPageOwnsHeader(section: SettingsSectionId): boolean {
  return section === "projects" || section === "machines";
}
