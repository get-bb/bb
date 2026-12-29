import type { ReactNode } from "react";
import { PageHeaderActions } from "@/components/layout/page-header-actions";

interface SettingsPageProps {
  action?: ReactNode;
  children: ReactNode;
  description?: string;
}

export function SettingsPage({
  action,
  children,
  description,
}: SettingsPageProps) {
  return (
    <div className="space-y-6">
      {action === undefined ? null : (
        <PageHeaderActions>{action}</PageHeaderActions>
      )}
      {description === undefined ? null : (
        <p className="text-sm leading-5 text-muted-foreground">{description}</p>
      )}
      <div className="space-y-8">{children}</div>
    </div>
  );
}
