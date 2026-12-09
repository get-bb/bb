import type { ReactNode } from "react";
import { Icon } from "@bb/shared-ui/icon";

export function SettingsInfoNote({
  ariaLabel,
  children,
  title,
}: {
  ariaLabel: string;
  children: ReactNode;
  title: string;
}) {
  return (
    <div
      role="note"
      aria-label={ariaLabel}
      className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3"
    >
      <Icon
        name="Info"
        className="mt-0.5 size-4 shrink-0 text-subtle-foreground"
        aria-hidden
      />
      <div className="min-w-0 space-y-1 text-xs leading-relaxed text-subtle-foreground">
        <p className="font-medium text-foreground">{title}</p>
        {children}
      </div>
    </div>
  );
}
