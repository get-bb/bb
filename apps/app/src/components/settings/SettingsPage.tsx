import type { ReactNode } from "react";
import { PageHeaderActions } from "@/components/layout/page-header-actions";
import {
  getSettingsPageDescription,
  type SettingsSectionId,
} from "./settings-sections";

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
