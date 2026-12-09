import type { ReactNode } from "react";
import { SettingsPageHeader } from "@bb/shared-ui/settings-section";
import {
  getSettingsPageDescription,
  getSettingsSectionLabel,
  type SettingsSectionId,
} from "./settings-sections";

interface SettingsPageProps {
  action?: ReactNode;
  children: ReactNode;
  section: SettingsSectionId;
}

export function SettingsPage({ action, children, section }: SettingsPageProps) {
  return (
    <div className="space-y-6">
      <SettingsPageHeader
        title={getSettingsSectionLabel(section)}
        description={getSettingsPageDescription(section) ?? undefined}
        action={action}
      />
      <div className="space-y-8">{children}</div>
    </div>
  );
}

export function settingsPageOwnsHeader(section: SettingsSectionId): boolean {
  return section === "projects" || section === "machines";
}
