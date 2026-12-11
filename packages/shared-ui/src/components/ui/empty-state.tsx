import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";
import { ActivityMotion, type ActivityMotionKind } from "./activity-motion";
import { Icon, type IconName } from "./icon";

export interface EmptyStateProps {
  message: string;
  icon?: IconName;
  className?: string;
  iconClassName?: string;
  iconMotion?: ActivityMotionKind;
  messageClassName?: string;
}

export function EmptyState({
  message,
  icon,
  className,
  iconClassName,
  iconMotion,
  messageClassName,
}: EmptyStateProps) {
  const iconClasses = cn(
    "size-4 shrink-0 text-subtle-foreground",
    iconClassName,
  );
  return (
    <div className={cn("flex items-center gap-2", className)}>
      {icon && iconMotion ? (
        <ActivityMotion
          motion={iconMotion}
          icon={icon}
          className="shrink-0"
          iconClassName={iconClasses}
          aria-hidden
        />
      ) : icon ? (
        <Icon name={icon} aria-hidden="true" className={iconClasses} />
      ) : null}
      <p
        className={cn(
          "text-xs leading-5 text-muted-foreground",
          messageClassName,
        )}
      >
        {message}
      </p>
    </div>
  );
}

type EmptyStatePanelProps = HTMLAttributes<HTMLDivElement>;

export function EmptyStatePanel({
  className,
  children,
  ...props
}: EmptyStatePanelProps) {
  return (
    <div
      className={cn(
        "rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
