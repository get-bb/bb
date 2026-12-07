import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import type {
  PluginComposerThreadRowStatus,
  PluginSidebarThreadIndicator,
  PluginThreadStatusGlyphProps,
} from "@get-bb/plugin-sdk";
import {
  threadIndicatorLabel,
  visibleThreadRowStatus,
} from "@get-bb/plugin-sdk/internal/thread-status";
import { pluginIconName } from "@/components/plugin/PluginIcon";
import {
  SIDEBAR_STATUS_ICON_CLASS,
  SIDEBAR_SUCCESS_STATUS_COLOR_CLASS,
  SIDEBAR_SUCCESS_STATUS_DOT_CLASS,
  SIDEBAR_WORKING_STATUS_COLOR_CLASS,
} from "@bb/shared-ui/sidebar-row-classes";

const WORKING_ACTIVITY_ICONS = {
  workflow: "Workflow",
  "plan-mode": "ListTodo",
} satisfies Partial<Record<PluginSidebarThreadIndicator, IconName>>;

const BACKGROUND_ACTIVITY_ICONS = {
  "background-agent": "UserRoundPlus",
  "background-command": "Terminal",
} satisfies Partial<Record<PluginSidebarThreadIndicator, IconName>>;

const WAITING_ICONS = {
  "waiting-for-input": "CircleQuestion",
  "queued-waiting": "Clock",
} satisfies Partial<Record<PluginSidebarThreadIndicator, IconName>>;

function ThreadDraftIndicator({
  hideIdleLabel = false,
  isWorking,
  size,
}: {
  hideIdleLabel?: boolean;
  isWorking: boolean;
  size: "default" | "compact";
}) {
  const label = threadIndicatorLabel(isWorking ? "working-draft" : "draft");
  return (
    <ActivityMotion
      motion="shine"
      active={isWorking}
      icon="Edit"
      className="pointer-events-none"
      iconClassName={cn(
        "pointer-events-none shrink-0",
        size === "compact" ? "size-3.5" : SIDEBAR_STATUS_ICON_CLASS,
        isWorking
          ? SIDEBAR_WORKING_STATUS_COLOR_CLASS
          : "text-muted-foreground",
      )}
      {...(!isWorking && hideIdleLabel
        ? { "aria-hidden": true }
        : { "aria-label": label ?? undefined })}
    />
  );
}

function PluginThreadRowStatusIndicator({
  status,
  size,
}: {
  status: PluginComposerThreadRowStatus;
  size: "default" | "compact";
}) {
  const iconSizeClass =
    size === "compact" ? "size-3.5" : SIDEBAR_STATUS_ICON_CLASS;
  if (status.tone === "running") {
    return (
      <ActivityMotion
        motion="pulse"
        className={cn(
          "inline-flex items-center justify-center",
          iconSizeClass,
          "text-success",
        )}
      >
        <ActivityMotion
          motion="shine"
          icon={pluginIconName(status.icon)}
          className="pointer-events-none"
          iconClassName={cn("pointer-events-none shrink-0", iconSizeClass)}
          aria-label={status.label}
        />
      </ActivityMotion>
    );
  }

  return (
    <Icon
      name={pluginIconName(status.icon)}
      className={cn(
        "pointer-events-none shrink-0",
        iconSizeClass,
        status.tone === "success"
          ? SIDEBAR_SUCCESS_STATUS_COLOR_CLASS
          : status.tone === "error"
            ? "text-destructive"
            : "text-muted-foreground",
      )}
      aria-label={status.label}
    />
  );
}

export function ThreadStatusGlyph({
  indicator,
  archived = false,
  rowStatus = null,
  hideIdleDraftLabel = false,
  size = "default",
}: PluginThreadStatusGlyphProps) {
  const iconSizeClass =
    size === "compact" ? "size-3.5" : SIDEBAR_STATUS_ICON_CLASS;
  if (archived) {
    return (
      <Icon
        name="Archive"
        className={iconSizeClass}
        aria-label="Archived thread"
      />
    );
  }
  const shownRowStatus = visibleThreadRowStatus(indicator, rowStatus);
  if (shownRowStatus) {
    return (
      <PluginThreadRowStatusIndicator status={shownRowStatus} size={size} />
    );
  }

  switch (indicator) {
    case "unread-error":
    case "queued-failed":
      return (
        <Icon
          name="CircleX"
          className={cn("text-destructive", iconSizeClass)}
          aria-label={threadIndicatorLabel(indicator) ?? undefined}
        />
      );
    case "waiting-for-input":
    case "queued-waiting":
      return (
        <Icon
          name={WAITING_ICONS[indicator]}
          className={cn("text-muted-foreground/75", iconSizeClass)}
          aria-label={threadIndicatorLabel(indicator) ?? undefined}
        />
      );
    case "working-draft":
      return <ThreadDraftIndicator isWorking size={size} />;
    case "workflow":
    case "plan-mode":
      return (
        <ActivityMotion
          motion="shine"
          icon={WORKING_ACTIVITY_ICONS[indicator]}
          iconClassName={cn(SIDEBAR_WORKING_STATUS_COLOR_CLASS, iconSizeClass)}
          aria-label={threadIndicatorLabel(indicator) ?? undefined}
        />
      );
    case "background-agent":
    case "background-command":
      return (
        <Icon
          name={BACKGROUND_ACTIVITY_ICONS[indicator]}
          className={cn(SIDEBAR_SUCCESS_STATUS_COLOR_CLASS, iconSizeClass)}
          aria-label={threadIndicatorLabel(indicator) ?? undefined}
        />
      );
    case "runtime":
      return (
        <ActivityMotion
          motion="spin"
          icon="Loading"
          iconClassName={cn(SIDEBAR_WORKING_STATUS_COLOR_CLASS, iconSizeClass)}
          aria-label={threadIndicatorLabel(indicator) ?? undefined}
        />
      );
    case "draft":
      return (
        <ThreadDraftIndicator
          hideIdleLabel={hideIdleDraftLabel}
          isWorking={false}
          size={size}
        />
      );
    case "unread-success":
      return (
        <span
          className={SIDEBAR_SUCCESS_STATUS_DOT_CLASS}
          aria-label={threadIndicatorLabel(indicator) ?? undefined}
        />
      );
    case "none":
      return null;
  }
}
