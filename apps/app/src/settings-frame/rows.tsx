import type { ReactNode } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { CHROME_SECTION_LABEL_CLASS } from "@bb/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  PROJECT_LIST_ACTION_BUTTON_CLASS,
  SIDEBAR_STANDARD_ROW_PADDING_CLASS,
} from "@bb/shared-ui/sidebar-row-classes";

export function SettingsRowIcon({ name }: { name: IconName }) {
  return <Icon name={name} className={COARSE_POINTER_ICON_SIZE_CLASS} />;
}

export function SettingsLinkRow({
  active,
  icon,
  label,
  to,
  trailing,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  to: string;
  trailing?: ReactNode;
}) {
  return (
    <Button
      asChild
      size="sm"
      variant="ghost"
      className={cn(
        PROJECT_LIST_ACTION_BUTTON_CLASS,
        "w-full",
        active && "bg-sidebar-accent text-sidebar-foreground",
      )}
    >
      <UrlLink href={to} aria-current={active ? "page" : undefined}>
        {icon}
        <span
          className={cn(
            "min-w-0 truncate text-left",
            trailing === undefined && "flex-1",
          )}
        >
          {label}
        </span>
        {trailing}
      </UrlLink>
    </Button>
  );
}

export function SettingsActionRow({
  icon,
  label,
  onClick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testId: string;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      data-testid={testId}
      className={cn(PROJECT_LIST_ACTION_BUTTON_CLASS, "w-full")}
      onClick={onClick}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
    </Button>
  );
}

export function SettingsRowGroup({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <>
      {label === undefined ? null : (
        <div className="mt-4">
          <div
            className={cn(
              CHROME_SECTION_LABEL_CLASS,
              SIDEBAR_STANDARD_ROW_PADDING_CLASS,
            )}
          >
            {label}
          </div>
        </div>
      )}
      <div className="mt-1 space-y-0.5">{children}</div>
    </>
  );
}
