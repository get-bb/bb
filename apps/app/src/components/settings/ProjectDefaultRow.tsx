import type { ReactNode } from "react";
import { SettingsWithControl } from "@bb/shared-ui/settings-section";

export function ProjectDefaultRow({
  label,
  description,
  children,
}: {
  label: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="py-2.5 first:pt-0 last:pb-0">
      <SettingsWithControl label={label} description={description}>
        <div className="flex min-h-8 flex-wrap items-center gap-1 @min-[36rem]/settings:justify-end">
          {children}
        </div>
      </SettingsWithControl>
    </div>
  );
}

export function ProjectDefaultWarning({ children }: { children: string }) {
  return <span className="text-destructive-text">{children}</span>;
}

export function notSetDescription(fallback: string | null): string {
  return fallback === null ? "Not set." : `Not set. ${fallback}`;
}
