import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useTopDownReveal } from "@/lib/top-down-reveal";
import type { BbDesktopInfo } from "@bb/desktop-contract";
import type { ProviderInfo } from "@bb/domain";
import type {
  SystemAppUpdateResult,
  SystemAppUpdateStatus,
  SystemMobileAppReleasesResponse,
  SystemVersionResponse,
} from "@bb/server-contract";
import { MobilePlatformIcon } from "@bb/shared-ui/mobile-platform-icon";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import {
  RECOMMENDED_MOBILE_APP,
  type MobileAppInstall,
} from "@/lib/native-shell/mobile-app-update";
import {
  RETRY_ACTION_ICON,
  UPDATE_ACTION_ICON,
  UPDATE_STATE_PRESENTATION,
  type UpdateState,
} from "@bb/domain/update-state";
import { Button, type ButtonProps } from "@bb/shared-ui/button";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { persistentHostIconName } from "@/lib/host-display";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import {
  ResourceActionButton,
  ResourceListState,
} from "@bb/shared-ui/resource-list";
import {
  hasProviderCliAction,
  isProviderCliUpdateIssue,
  providerCliEntries,
  useProviderCliInstallRunner,
  type ProviderCliActionableIssue,
  type ProviderCliIssue,
  type ProviderCliStatusEntry,
} from "@/components/provider-cli/provider-cli-install";
import { openProviderCliInstallLog } from "@/components/provider-cli/provider-cli-install-log";
import {
  PROVIDER_CLI_FAILURE_SUMMARIES,
  providerCliJobKey,
  type ProviderCliInstallFailure,
} from "@/components/provider-cli/provider-cli-install-store";
import {
  checkErrorDescription,
  getAppUpdateCheckSnapshot,
  startAppUpdateCheck,
  subscribeAppUpdateCheck,
} from "@/components/settings/app-update-check-store";
import { openAppUpdateResultDetails } from "@/components/app-update/app-update-details-store";
import {
  formatAppUpdateRevision,
  formatAppUpdateTarget,
  isDesktopOwnedServer,
  pendingAppUpdateResult,
  runningThreadsCaption,
  scheduledAppUpdateCaption,
} from "@/components/app-update/app-update-presentation";
import { SplitButton } from "@/components/ui/split-button";
import { appToast } from "@/components/ui/app-toast";
import { BbLogo } from "@/components/ui/bb-logo";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { Switch } from "@bb/shared-ui/switch";
import { showProviderCliUpdatesAtom } from "@/components/sidebar/sidebar-update-preferences";
import { refreshHostProviderCliStatus } from "@/hooks/cache-owners/provider-cli-status-cache-owner";
import { hydrateAppUpdateStatus } from "@/hooks/cache-owners/app-update-cache-owner";
import { hydrateSystemVersionCache } from "@/hooks/cache-owners/system-version-cache-owner";
import {
  useCancelScheduledAppUpdate,
  useSetAutoAppUpdate,
} from "@/hooks/mutations/app-update-mutations";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { useRetryHostUpdate } from "@/hooks/mutations/host-mutations";
import { useStartPluginUpdates } from "@/hooks/useStartPluginUpdates";
import { useStartAppUpdate } from "@/components/app-update/useStartAppUpdate";
import {
  useUpdateInventory,
  type UpdateInventoryMachine,
  type UpdateInventoryPlugin,
  type UpdateInventoryPlugins,
} from "@/hooks/useUpdateInventory";
import { usePluginUpdateCheck } from "@/hooks/queries/plugin-management-queries";
import { Link } from "react-router-dom";
import { getPluginDetailRoutePath } from "@/lib/route-paths";
import {
  isActivePluginUpdateJob,
  usePluginUpdateJobs,
} from "@/hooks/queries/plugin-update-job-queries";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  hostCanRetryUpdate,
  hostNeedsUpdate,
  hostUpdateIsStalled,
} from "@/lib/host-update-status";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";
import {
  useSystemConfig,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import { useMobileAppReleases } from "@/hooks/queries/system-settings-queries";
import { sdk } from "@/lib/sdk";
import {
  isReleaseVersion,
  nightlyBaseVersion,
  resolveReleaseUpdateVersion,
  resolveSourceUpdateNotes,
  type ReleaseVersionInput,
} from "./release-notes-model";
import { recordReleaseNotesOpened } from "./release-notes";
import { ReleaseNotesPanel } from "./ReleaseNotesPanel";

const BULK_RETRY_THRESHOLD = 1;

export function UpdateActionButton({
  label,
  tooltipLabel,
  icon,
  iconPosition = "start",
  visibleLabel,
  className,
  variant,
  loading = false,
  onClick,
}: {
  label: string;
  tooltipLabel?: string;
  icon: IconName;
  iconPosition?: "start" | "end";
  visibleLabel?: string;
  className?: string;
  variant?: ButtonProps["variant"];
  loading?: boolean;
  onClick?: () => void;
}) {
  if (visibleLabel === undefined) {
    return (
      <ResourceActionButton
        label={label}
        tooltipLabel={tooltipLabel}
        icon={icon}
        loading={loading}
        disabled={loading}
        className={cn(
          "size-7",
          variant === "default" &&
            "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground",
          className,
        )}
        onClick={() => onClick?.()}
      />
    );
  }
  const isQuiet = variant === undefined || variant === "ghost";
  return (
    <Button
      type="button"
      variant={variant ?? "ghost"}
      size="sm"
      aria-label={label}
      aria-busy={loading}
      className={cn(
        "h-7 gap-1.5 px-2.5 font-normal",
        isQuiet && "text-subtle-foreground hover:text-foreground",
        className,
      )}
      onClick={onClick}
    >
      {iconPosition === "end" ? visibleLabel : null}
      <ActivityMotion
        motion="spin"
        active={loading}
        icon={loading ? "Spinner" : icon}
        iconClassName="size-3.5"
        aria-hidden
      />
      {iconPosition === "start" ? visibleLabel : null}
    </Button>
  );
}

function UpdatesRow({
  leading,
  name,
  children,
  actions,
  note = null,
}: {
  leading: ReactNode;
  name: string;
  children: ReactNode;
  actions: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="@container/update-row min-w-0 px-4 py-3.5 text-sm">
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2">
        <span className="flex h-5 items-center justify-center">{leading}</span>
        <span
          className={cn(
            "min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1",
            note === null
              ? "contents @min-[32rem]/update-row:flex"
              : "col-start-2 -col-end-1 flex @min-[24rem]/update-row:col-end-3",
          )}
        >
          <span className="shrink-0 truncate text-sm font-medium text-foreground @min-[32rem]/update-row:w-16">
            {name}
          </span>
          <span className="col-start-2 -col-end-1 min-w-0 @min-[32rem]/update-row:flex-1">
            {children}
          </span>
          {note === null ? null : (
            <span className="basis-full text-xs leading-snug text-muted-foreground">
              {note}
            </span>
          )}
        </span>
        <span
          className={cn(
            "col-start-3 row-start-1 flex",
            note !== null &&
              "@max-[24rem]/update-row:col-start-2 @max-[24rem]/update-row:-col-end-1 @max-[24rem]/update-row:row-auto @max-[24rem]/update-row:mt-1 @max-[24rem]/update-row:*:ml-0",
          )}
        >
          {actions}
        </span>
      </div>
    </div>
  );
}

function RowVersions({
  current,
  latest,
}: {
  current: string | null;
  latest: string | null;
}) {
  if (current === null) {
    return null;
  }
  return (
    <span
      data-version-metadata
      className="min-w-0 shrink text-xs text-balance break-words text-muted-foreground tabular-nums"
    >
      {current}
      {latest !== null && latest !== current ? (
        <>
          <wbr />
          <span className="px-1 text-subtle-foreground/70">→</span>
          <wbr />
          <span className="font-semibold text-version-upgrade">{latest}</span>
        </>
      ) : null}
    </span>
  );
}

function RowMetadata({
  detail,
  current,
  latest,
  trailing = null,
}: {
  detail?: ReactNode;
  current: string | null;
  latest: string | null;
  trailing?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
      <RowVersions current={current} latest={latest} />
      {trailing}
      {detail}
    </span>
  );
}

function stateTextClass(state: UpdateState): string {
  return UPDATE_STATE_PRESENTATION[state].tone === "error"
    ? "font-semibold text-destructive"
    : "font-semibold text-subtle-foreground";
}

function RowStateCaption({
  state,
  children,
}: {
  state: UpdateState;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "min-w-0 text-xs text-balance break-words",
        stateTextClass(state),
      )}
    >
      {children}
    </span>
  );
}

function FailureIndicator({
  reason,
  openLabel,
  openTooltip,
  onOpen,
}: {
  reason: string;
  openLabel?: string;
  openTooltip?: string;
  onOpen?: () => void;
}) {
  const iconClassName =
    "flex size-6 shrink-0 items-center justify-center rounded-sm text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
  const icon = <Icon aria-hidden name="AlertTriangle" className="size-3.5" />;
  return (
    <span
      data-row-action
      className="-my-1 flex shrink-0 items-center self-center"
    >
      {onOpen === undefined ? null : <span className="sr-only">{reason}</span>}
      <TooltipProvider delayDuration={250}>
        <Tooltip>
          <TooltipTrigger asChild>
            {onOpen === undefined ? (
              <span
                role="img"
                aria-label={reason}
                tabIndex={0}
                className={iconClassName}
              >
                {icon}
              </span>
            ) : (
              <button
                type="button"
                aria-label={openLabel}
                className={cn(
                  iconClassName,
                  "cursor-pointer hover:bg-state-hover",
                )}
                onClick={onOpen}
              >
                {icon}
              </button>
            )}
          </TooltipTrigger>
          <TooltipContent>
            {onOpen === undefined ? reason : openTooltip}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </span>
  );
}

function RowStateControl({
  state,
  actionIcon,
  actionLabel,
  actionTooltip,
  buttonLeading,
  buttonLabel,
  loading = false,
  live = false,
  onClick,
}: {
  state: UpdateState;
  actionIcon?: IconName;
  actionLabel?: string;
  actionTooltip?: string;
  buttonLeading?: ReactNode;
  buttonLabel?: string;
  loading?: boolean;
  live?: boolean;
  onClick?: () => void;
}) {
  const presentation = UPDATE_STATE_PRESENTATION[state];
  const icon = actionIcon ?? (presentation.icon as IconName | null);
  const spin = loading || presentation.inFlight === true;
  const srLabel = presentation.label;
  const explainOnHover = presentation.inFlight !== true;

  if (onClick !== undefined && buttonLabel !== undefined) {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={[srLabel, actionLabel].filter(Boolean).join(" · ")}
          aria-busy={loading}
          disabled={loading}
          className="h-6 shrink-0 gap-1.5 px-2 text-xs"
          onClick={onClick}
        >
          {loading ? (
            <ActivityMotion
              motion="spin"
              icon="Loading"
              iconClassName="size-3"
              aria-hidden
            />
          ) : (
            buttonLeading
          )}
          {buttonLabel}
        </Button>
      </span>
    );
  }

  if (onClick !== undefined && icon !== null) {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <UpdateActionButton
          label={[srLabel, actionLabel].filter(Boolean).join(" · ")}
          tooltipLabel={actionTooltip ?? actionLabel ?? presentation.label}
          icon={icon}
          loading={loading}
          onClick={onClick}
        />
      </span>
    );
  }

  if (icon === null) {
    return <span className="flex h-7 shrink-0 items-center" />;
  }

  const mark = (
    <span
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
      data-update-state={state}
      className="flex size-7 shrink-0 items-center justify-center"
    >
      <ActivityMotion
        motion="spin"
        active={spin}
        aria-hidden
        icon={icon}
        iconClassName={cn(
          "size-4",
          presentation.tone === "muted" &&
            (state === "up-to-date" ? "text-input" : "text-subtle-foreground"),
          presentation.tone === "error" && "text-destructive",
        )}
      />
      <span className="sr-only">{srLabel}</span>
    </span>
  );

  if (!explainOnHover) {
    return <span className="flex min-w-0 items-center gap-1.5">{mark}</span>;
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <TooltipProvider delayDuration={250}>
        <Tooltip>
          <TooltipTrigger asChild>{mark}</TooltipTrigger>
          <TooltipContent>{presentation.label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </span>
  );
}

function RowActions({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto flex h-5 shrink-0 items-center justify-end gap-1">
      {children}
    </span>
  );
}

interface BbAppUpdateRowsProps {
  name?: string;
  systemVersion: SystemVersionResponse | undefined;
  appUpdate?: SystemAppUpdateStatus | undefined;
  applyPending?: boolean;
  cancelScheduledPending?: boolean;
  desktopInfo: BbDesktopInfo | null;
  isDesktop: boolean;
  onApplyAppUpdate?: (() => void) | null;
  onCancelScheduledAppUpdate?: (() => void) | null;
  onRetryAppCheck?: (() => void) | null;
  onRelaunchDesktop: (() => void) | null;
  onRetryDesktop: (() => void) | null;
  onShowAppUpdateResult?: ((result: SystemAppUpdateResult) => void) | null;
  isChecking?: boolean;
  releaseNotes?: ReleaseNotesToggle | null;
}

export interface ReleaseNotesToggle {
  version: string;
  panelId: string;
  expanded: boolean;
  onToggle: () => void;
}

function ReleaseNotesToggleButton({
  version,
  panelId,
  expanded,
  onToggle,
}: ReleaseNotesToggle) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={expanded ? panelId : undefined}
      aria-label={`Changelog for bb ${version}`}
      className="inline-flex w-fit shrink-0 cursor-pointer items-center gap-0.5 rounded-sm text-xs text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none aria-expanded:text-foreground"
      onClick={onToggle}
    >
      Changelog
      <Icon
        aria-hidden
        name="ChevronRight"
        className={cn("size-3 transition-transform", expanded && "rotate-90")}
      />
    </button>
  );
}

export function BbAppUpdateRows({
  name: rowName = "Server",
  systemVersion,
  appUpdate,
  applyPending = false,
  cancelScheduledPending = false,
  desktopInfo,
  isDesktop,
  onApplyAppUpdate = null,
  onCancelScheduledAppUpdate = null,
  onRetryAppCheck = null,
  onRelaunchDesktop,
  onRetryDesktop,
  onShowAppUpdateResult = null,
  isChecking = false,
  releaseNotes = null,
}: BbAppUpdateRowsProps) {
  const notesLink =
    releaseNotes === null ? null : (
      <ReleaseNotesToggleButton {...releaseNotes} />
    );
  const settledStatus = isChecking ? (
    <RowStateControl live state="in-progress" />
  ) : (
    <RowStateControl state="up-to-date" />
  );
  const unavailableCheckControl =
    onRetryAppCheck === null ? null : (
      <RowStateControl
        state="latest-unknown"
        buttonLabel="Retry"
        actionLabel="Retry the release check"
        loading={isChecking}
        onClick={onRetryAppCheck}
      />
    );
  const row: BbAppRowRenderer = (metadata, indicator, caption, description) => (
    <UpdatesRow
      name={rowName}
      leading={
        <span data-bb-update-role="app" aria-hidden>
          <BbLogo className="size-4 -translate-y-px" />
        </span>
      }
      actions={<RowActions>{indicator}</RowActions>}
    >
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 flex-col gap-1 @min-[32rem]/update-row:flex-row @min-[32rem]/update-row:flex-wrap @min-[32rem]/update-row:items-baseline @min-[32rem]/update-row:gap-x-2">
          {metadata}
          {caption}
        </span>
        {description === undefined ? null : (
          <span className="mt-0.5 text-xs leading-snug text-muted-foreground">
            {description}
          </span>
        )}
      </span>
    </UpdatesRow>
  );
  if (isDesktop && desktopInfo === null) {
    return row(
      <RowMetadata current={null} latest={null} trailing={notesLink} />,
      <RowStateControl live state="in-progress" />,
    );
  }

  if (desktopInfo !== null) {
    const pendingVersion =
      desktopInfo.pendingVersion ?? desktopInfo.latestVersion;
    const latest = desktopInfo.updateAvailable ? pendingVersion : null;
    const metadata = (
      <RowMetadata
        current={desktopInfo.version}
        latest={latest}
        trailing={notesLink}
      />
    );

    if (desktopInfo.updateDownloaded) {
      return row(
        metadata,
        <RowStateControl
          state="restart-required"
          buttonLabel="Relaunch"
          actionLabel="Relaunch bb to finish updating"
          onClick={() => onRelaunchDesktop?.()}
        />,
      );
    }
    if (desktopInfo.downloadState === "downloading") {
      return row(metadata, <RowStateControl live state="in-progress" />);
    }
    if (desktopInfo.downloadState === "failed") {
      return row(
        metadata,
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Retry"
          actionLabel="Retry the download"
          onClick={() => onRetryDesktop?.()}
        />,
        <FailureIndicator reason="Download failed" />,
      );
    }
    if (desktopInfo.updateAvailable) {
      return row(metadata, <RowStateControl state="update-available" />);
    }
    if (desktopInfo.latestVersion === null) {
      const checkDesktop = onRetryAppCheck ?? onRetryDesktop;
      const unchecked = desktopInfo.lastCheckedAt === null;
      return row(
        metadata,
        checkDesktop === null ? (
          isChecking ? (
            settledStatus
          ) : null
        ) : (
          <RowStateControl
            state="latest-unknown"
            buttonLabel={unchecked ? "Check" : "Retry"}
            actionLabel={
              unchecked
                ? "Check for desktop releases"
                : "Retry the desktop release check"
            }
            loading={isChecking}
            onClick={checkDesktop}
          />
        ),
        undefined,
        isChecking
          ? "Checking for a newer desktop release…"
          : unchecked
            ? "Desktop updates haven't been checked yet."
            : "Couldn't determine the latest desktop release.",
      );
    }
    return row(metadata, settledStatus);
  }

  if (
    appUpdate !== undefined &&
    (appUpdate.support.kind === "supported" ||
      appUpdate.desktopUpdateSupported === true)
  ) {
    return (
      <InAppUpdateRow
        installKind={systemVersion?.installKind ?? null}
        status={appUpdate}
        applyPending={applyPending}
        cancelScheduledPending={cancelScheduledPending}
        settledStatus={settledStatus}
        unavailableCheckControl={unavailableCheckControl}
        row={row}
        trailing={notesLink}
        onApply={onApplyAppUpdate}
        onCancelScheduled={onCancelScheduledAppUpdate}
        onShowResult={onShowAppUpdateResult}
      />
    );
  }

  if (systemVersion === undefined) {
    return row(
      <RowMetadata current={null} latest={null} trailing={notesLink} />,
      <RowStateControl state="in-progress" />,
    );
  }

  if (systemVersion.installKind === "source") {
    return row(
      <RowMetadata
        detail={
          <span className="shrink-0 text-xs text-muted-foreground">
            Source checkout
          </span>
        }
        current={
          systemVersion.currentCommit === null
            ? `Build ${systemVersion.currentVersion}`
            : systemVersion.currentCommit.slice(0, 7)
        }
        latest={null}
        trailing={notesLink}
      />,
      null,
    );
  }

  const desktopHostedServer =
    systemVersion.installKind === "desktop" ||
    (appUpdate !== undefined && isDesktopOwnedServer(appUpdate));
  const metadata = (
    <RowMetadata
      detail={
        systemVersion.updateAvailable && !desktopHostedServer ? (
          <span className="hidden truncate font-mono text-xs text-muted-foreground sm:inline">
            {systemVersion.upgradeCommand}
          </span>
        ) : undefined
      }
      current={systemVersion.currentVersion}
      latest={
        systemVersion.updateAvailable ? systemVersion.latestVersion : null
      }
      trailing={notesLink}
    />
  );

  if (systemVersion.updateAvailable) {
    if (desktopHostedServer) {
      return row(metadata, <RowStateControl state="update-available" />);
    }
    return row(
      metadata,
      <RowStateControl
        state="update-available"
        actionIcon="Copy"
        actionLabel="Copy the upgrade command"
        actionTooltip="Copy command"
        onClick={() => {
          void copyToClipboardWithToast(systemVersion.upgradeCommand, {
            successMessage: "Upgrade command copied",
            errorMessage: "Couldn't copy upgrade command",
          });
        }}
      />,
    );
  }

  if (systemVersion.latestVersion === null) {
    return row(
      metadata,
      unavailableCheckControl,
      undefined,
      isChecking
        ? "Checking npm for a newer release…"
        : "Couldn't check npm for a newer release.",
    );
  }
  return row(metadata, settledStatus);
}

function ScheduledUpdateSplitButton({
  updateNowPending,
  onUpdateNow,
  skipPending,
  onSkip,
}: {
  updateNowPending: boolean;
  onUpdateNow: () => void;
  skipPending: boolean;
  onSkip: () => void;
}) {
  return (
    <SplitButton
      className="h-6 px-2 text-xs"
      disabled={updateNowPending}
      primaryAction={{ label: "Update now", onSelect: onUpdateNow }}
      primaryTooltip="Restart into the update without waiting for threads"
      triggerLabel="More update options"
      mobileTitle="Update bb"
      secondaryActions={[
        {
          id: "skip-version",
          label: "Skip this version",
          disabled: skipPending,
          onSelect: onSkip,
        },
      ]}
    />
  );
}

type BbAppRowRenderer = (
  metadata: ReactNode,
  indicator: ReactNode,
  caption?: ReactNode,
  description?: ReactNode,
) => ReactNode;

function InAppUpdateRow({
  status,
  installKind,
  applyPending,
  cancelScheduledPending,
  settledStatus,
  unavailableCheckControl,
  row,
  trailing,
  onApply,
  onCancelScheduled,
  onShowResult,
}: {
  status: SystemAppUpdateStatus;
  installKind: SystemVersionResponse["installKind"];
  applyPending: boolean;
  cancelScheduledPending: boolean;
  settledStatus: ReactNode;
  unavailableCheckControl: ReactNode;
  row: BbAppRowRenderer;
  trailing: ReactNode;
  onApply: (() => void) | null;
  onCancelScheduled: (() => void) | null;
  onShowResult: ((result: SystemAppUpdateResult) => void) | null;
}) {
  const available = status.available;
  const metadata = (
    <RowMetadata
      detail={
        installKind === "source" ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            Source checkout
          </span>
        ) : undefined
      }
      current={formatAppUpdateRevision(status.current)}
      latest={available === null ? null : formatAppUpdateTarget(available)}
      trailing={trailing}
    />
  );
  const activity = status.activity;
  if (activity.phase === "preparing") {
    return row(
      metadata,
      <RowStateControl live state="in-progress" />,
      <RowStateCaption state="in-progress">{activity.step}</RowStateCaption>,
    );
  }
  if (activity.phase === "restarting") {
    return row(
      metadata,
      <RowStateControl live state="in-progress" />,
      <RowStateCaption state="in-progress">Restarting</RowStateCaption>,
    );
  }
  if (status.scheduled != null) {
    return row(
      metadata,
      onCancelScheduled === null || onApply === null ? null : (
        <ScheduledUpdateSplitButton
          updateNowPending={applyPending}
          onUpdateNow={onApply}
          skipPending={cancelScheduledPending}
          onSkip={onCancelScheduled}
        />
      ),
      <RowStateCaption state="update-available">
        {scheduledAppUpdateCaption(
          status.runningThreadCount,
          status.scheduled.requiredIdleMs,
        )}
      </RowStateCaption>,
    );
  }

  const failedResult = pendingAppUpdateResult(status);
  const failure =
    failedResult !== null && failedResult.outcome !== "updated"
      ? failedResult
      : null;
  const updateButton =
    available === null || status.blocked !== null || onApply === null ? null : (
      <RowStateControl
        state={failure === null ? "update-available" : "failed"}
        buttonLeading={
          <Icon aria-hidden name={UPDATE_ACTION_ICON} className="size-3" />
        }
        buttonLabel={failure === null ? "Update" : undefined}
        actionIcon={
          failure === null ? undefined : (RETRY_ACTION_ICON as IconName)
        }
        actionTooltip={failure === null ? undefined : "Retry"}
        actionLabel="Download the update and restart bb"
        loading={applyPending}
        onClick={onApply}
      />
    );
  if (failure !== null) {
    return row(
      metadata,
      updateButton,
      <FailureIndicator
        reason="Last update failed"
        openLabel="View the failed bb update"
        openTooltip="View details"
        onOpen={onShowResult === null ? undefined : () => onShowResult(failure)}
      />,
    );
  }
  if (status.blocked !== null) {
    return row(
      metadata,
      ((status.support.kind === "supported" && status.support.mode === "npm") ||
        status.desktopUpdateSupported === true) &&
        status.blocked.reason === "fetch-failed"
        ? unavailableCheckControl
        : null,
      undefined,
      status.blocked.message,
    );
  }
  if (updateButton !== null) {
    const captions = [
      status.autoUpdate && status.availableSkipped
        ? "Skipped until a newer version"
        : null,
      status.runningThreadCount > 0
        ? runningThreadsCaption(status.runningThreadCount)
        : null,
    ].filter((caption) => caption !== null);
    return row(
      metadata,
      updateButton,
      captions.length === 0 ? undefined : (
        <RowStateCaption state="update-available">
          {captions.join(" · ")}
        </RowStateCaption>
      ),
    );
  }
  return row(
    metadata,
    available === null ? (
      settledStatus
    ) : (
      <RowStateControl state="update-available" />
    ),
  );
}

function machineHasRelevantHealthStatus(
  machine: UpdateInventoryMachine,
): boolean {
  return (
    machine.statusError ||
    machine.canRetryDaemonUpdate ||
    machine.host.status !== "connected"
  );
}

function providerStatusIsVisible(machine: UpdateInventoryMachine): boolean {
  return !(
    machine.canRetryDaemonUpdate ||
    machine.host.status !== "connected" ||
    machine.statusError ||
    machine.statusPending ||
    machine.providerStatus === null
  );
}

function visibleProviderUpdateIssues(
  machine: UpdateInventoryMachine,
): ProviderCliIssue[] {
  if (!providerStatusIsVisible(machine)) {
    return [];
  }
  return machine.issues.filter(isProviderCliUpdateIssue);
}

function visibleInstalledProviderEntries(
  machine: UpdateInventoryMachine,
): ProviderCliStatusEntry[] {
  if (!providerStatusIsVisible(machine) || machine.providerStatus === null) {
    return [];
  }
  return providerCliEntries(machine.providerStatus).filter(
    (entry) => entry.status.installed,
  );
}

type MachineDaemonState = "updating" | "stalled" | "ahead" | "offline";

function machineDaemonState(
  machine: UpdateInventoryMachine,
  now: number,
): MachineDaemonState | null {
  const { host } = machine;
  if (machine.canRetryDaemonUpdate) {
    return hostUpdateIsStalled(host, now) ? "stalled" : "updating";
  }
  if (hostNeedsUpdate(host) && !hostCanRetryUpdate(host)) {
    return "ahead";
  }
  return host.status === "connected" ? null : "offline";
}

function machineNeedsAttention(
  machine: UpdateInventoryMachine,
  now: number,
): boolean {
  const daemon = machineDaemonState(machine, now);
  return (
    (daemon !== null && daemon !== "offline") ||
    machine.statusError ||
    visibleProviderUpdateIssues(machine).length > 0
  );
}

interface ProviderCliJobState {
  runningJobKey: string | null;
  queuedJobKeys: ReadonlySet<string>;
  failuresByJobKey: ReadonlyMap<string, ProviderCliInstallFailure>;
}

interface MachineProviderItem {
  provider: ProviderCliStatusEntry["provider"];
  status: ProviderCliStatusEntry["status"];
  issue: ProviderCliIssue | null;
  activity: "running" | "queued" | null;
  failure: ProviderCliInstallFailure | null;
}

function machineProviderItems(
  machine: UpdateInventoryMachine,
  jobs: ProviderCliJobState,
): MachineProviderItem[] {
  const issuesByProvider = new Map(
    visibleProviderUpdateIssues(machine).map((issue) => [
      issue.provider,
      issue,
    ]),
  );
  return visibleInstalledProviderEntries(machine).map(
    ({ provider, status }) => {
      const issue = issuesByProvider.get(provider) ?? null;
      const jobKey = providerCliJobKey(machine.host.id, provider);
      const storedFailure = jobs.failuresByJobKey.get(jobKey) ?? null;
      return {
        provider,
        status,
        issue,
        activity:
          jobs.runningJobKey === jobKey
            ? "running"
            : jobs.queuedJobKeys.has(jobKey)
              ? "queued"
              : null,
        failure:
          issue !== null &&
          storedFailure?.issueFingerprint === issue.fingerprint
            ? storedFailure
            : null,
      };
    },
  );
}

function itemIsStartable(
  item: MachineProviderItem,
): item is MachineProviderItem & {
  issue: ProviderCliActionableIssue;
} {
  return (
    item.issue !== null &&
    hasProviderCliAction(item.issue) &&
    item.activity === null
  );
}

const UPDATER_NAMES: Record<string, string> = {
  brew: "Homebrew",
  bun: "Bun",
  mise: "mise",
  npm: "npm",
  pnpm: "pnpm",
};

function executableBaseName(path: string): string {
  return (path.split(/[\\/]/u).pop() ?? path).replace(
    /\.(?:exe|cmd|bat)$/iu,
    "",
  );
}

function firstShellWord(command: string): string | null {
  const word = /^(?:'[^']*'|\\'|[^\s'])+/u.exec(command.trim())?.[0];
  return word === undefined
    ? null
    : word.replace(
        /'([^']*)'|\\(')/gu,
        (_match, quoted: string | undefined, escaped: string | undefined) =>
          quoted ?? escaped ?? "",
      );
}

export function providerCliUpdaterName(
  status: ProviderCliStatusEntry["status"],
): string | null {
  const command =
    status.installAction === null
      ? null
      : firstShellWord(status.installAction.command);
  if (command === null || command.length === 0) {
    return null;
  }
  const executable = executableBaseName(command);
  if (executable === executableBaseName(status.executableName)) {
    return "Built-in updater";
  }
  return UPDATER_NAMES[executable] ?? executable;
}

function providerItemState(item: MachineProviderItem): UpdateState {
  if (item.issue === null) {
    return item.status.latestVersion === null ? "latest-unknown" : "up-to-date";
  }
  return item.issue.action === null ? "update-manually" : "update-available";
}

function ProviderAvatar({
  item,
  providerInfo,
  onToggle,
}: {
  item: MachineProviderItem;
  providerInfo: ProviderInfo | undefined;
  onToggle: () => void;
}) {
  const manual = item.issue?.action === null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-provider-avatar={item.provider}
          data-provider-activity={
            item.failure !== null ? "failed" : (item.activity ?? undefined)
          }
          data-provider-manual={manual ? "" : undefined}
          className={cn(
            "relative z-10 -ml-1.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full ring-2 ring-card first:ml-0",
            manual
              ? "bg-card outline-1 -outline-offset-1 outline-subtle-foreground outline-dashed"
              : "bg-muted",
          )}
          onClick={onToggle}
        >
          <ProviderIcon
            providerKind="agent"
            provider={providerInfo ?? { id: item.provider }}
            className={cn("size-3.5", manual && "opacity-60")}
          />
          {item.activity === "running" ? (
            <ActivityMotion
              motion="spin"
              aria-hidden
              className="absolute -inset-0.5 rounded-full border-2 border-transparent border-t-foreground"
            />
          ) : null}
          {item.failure !== null ? (
            <span
              aria-hidden
              className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-destructive ring-2 ring-card"
            />
          ) : null}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {item.status.displayName}
        {item.status.currentVersion === null
          ? null
          : ` ${item.status.currentVersion}`}
        {item.status.latestVersion === null ||
        item.status.latestVersion === item.status.currentVersion
          ? null
          : ` → ${item.status.latestVersion}`}
      </TooltipContent>
    </Tooltip>
  );
}

function ProviderDetailRow({
  hostName,
  item,
  providerInfo,
  onStart,
}: {
  hostName: string;
  item: MachineProviderItem;
  providerInfo: ProviderInfo | undefined;
  onStart: (issue: ProviderCliActionableIssue) => void;
}) {
  const { status, issue, failure } = item;
  const state = providerItemState(item);
  const updater = issue === null ? null : providerCliUpdaterName(status);
  const retryIssue =
    failure !== null && itemIsStartable(item) ? item.issue : null;
  return (
    <div
      data-provider-row={item.provider}
      className="grid min-h-8 min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2.5 py-1.5 text-sm"
    >
      <span
        data-provider-icon={item.provider}
        aria-hidden
        className="flex h-5 w-3.5 shrink-0 items-center justify-center"
      >
        <ProviderIcon
          providerKind="agent"
          provider={providerInfo ?? { id: item.provider }}
          className="size-3.5 text-muted-foreground"
        />
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="w-28 shrink-0 truncate text-foreground">
          {status.displayName}
        </span>
        <RowVersions
          current={status.currentVersion}
          latest={issue !== null ? status.latestVersion : null}
        />
      </span>
      <span className="flex h-5 shrink-0 items-center justify-end gap-1.5">
        {state === "update-manually" ? (
          <span className="text-xs text-subtle-foreground">
            {UPDATE_STATE_PRESENTATION["update-manually"].label}
          </span>
        ) : updater === null || status.installAction === null ? null : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                data-provider-updater
                tabIndex={0}
                className="rounded-sm text-xs text-subtle-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                {updater}
              </span>
            </TooltipTrigger>
            <TooltipContent>
              <code className="font-mono">{status.installAction.command}</code>
            </TooltipContent>
          </Tooltip>
        )}
        {failure === null ? null : (
          <FailureIndicator
            reason={PROVIDER_CLI_FAILURE_SUMMARIES[failure.kind]}
            openLabel={`View ${status.displayName} update log`}
            openTooltip="View log"
            onOpen={() => openProviderCliInstallLog(failure.logDialogState)}
          />
        )}
        {item.activity !== null ? (
          <RowStateControl live state="in-progress" />
        ) : retryIssue !== null ? (
          <RowStateControl
            state="failed"
            actionIcon={RETRY_ACTION_ICON as IconName}
            actionLabel={`Retry ${status.displayName} on ${hostName}`}
            actionTooltip="Retry"
            onClick={() => onStart(retryIssue)}
          />
        ) : state === "up-to-date" || state === "latest-unknown" ? (
          <RowStateControl state={state} />
        ) : null}
      </span>
    </div>
  );
}

interface MachineUpdateRowProps extends ProviderCliJobState {
  machine: UpdateInventoryMachine;
  now: number;
  tags: readonly string[];
  expanded: boolean;
  retryUpdatePending: boolean;
  onToggle: () => void;
  onStartInstall: (hostId: string, issue: ProviderCliActionableIssue) => void;
  onRetryDaemonUpdate: (hostId: string) => void;
  onRecheckClis: (hostId: string) => void;
}

function MachineRowNote({
  machine,
  daemon,
  items,
  retryUpdatePending,
  onStartInstall,
  onRetryDaemonUpdate,
  onRecheckClis,
}: Pick<
  MachineUpdateRowProps,
  | "machine"
  | "retryUpdatePending"
  | "onStartInstall"
  | "onRetryDaemonUpdate"
  | "onRecheckClis"
> & {
  daemon: MachineDaemonState | null;
  items: MachineProviderItem[];
}) {
  const { host } = machine;
  if (daemon === "updating") {
    return (
      <>
        <RowStateCaption state="in-progress">Updating bb</RowStateCaption>
        <RowStateControl live state="in-progress" />
      </>
    );
  }
  if (daemon === "stalled") {
    return (
      <>
        <RowStateCaption state="failed">Update didn't finish</RowStateCaption>
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Retry"
          actionLabel={`Retry on ${host.name} now`}
          loading={retryUpdatePending}
          onClick={() => onRetryDaemonUpdate(host.id)}
        />
      </>
    );
  }
  if (daemon === "ahead") {
    return (
      <RowStateCaption state="offline">
        Update this app to reconnect
      </RowStateCaption>
    );
  }
  if (daemon === "offline") {
    return <RowStateCaption state="offline">Offline</RowStateCaption>;
  }
  if (machine.statusError) {
    return (
      <>
        <RowStateCaption state="failed">
          Couldn't check for updates
        </RowStateCaption>
        <RowStateControl
          state="failed"
          actionIcon={RETRY_ACTION_ICON as IconName}
          actionTooltip="Retry"
          actionLabel={`Check ${host.name}'s CLIs again`}
          loading={machine.statusFetching}
          onClick={() => onRecheckClis(host.id)}
        />
      </>
    );
  }
  const failed = items.filter((item) => item.failure !== null);
  if (failed.length > 0) {
    const retryable = failed.filter(itemIsStartable);
    return (
      <>
        <RowStateCaption state="failed">
          {failed.length === 1
            ? `${failed[0]?.status.displayName} failed`
            : `${failed.length} failed`}
        </RowStateCaption>
        {retryable.length === 0 ? null : (
          <RowStateControl
            state="failed"
            actionIcon={RETRY_ACTION_ICON as IconName}
            actionTooltip="Retry"
            actionLabel={`Retry failed updates on ${host.name}`}
            onClick={() => {
              for (const item of retryable) {
                onStartInstall(host.id, item.issue);
              }
            }}
          />
        )}
      </>
    );
  }
  const manual = items.filter((item) => item.issue?.action === null).length;
  if (manual > 0) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="rounded-sm text-xs text-subtle-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {manual} manual
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {UPDATE_STATE_PRESENTATION["update-manually"].label}
        </TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

export function MachineUpdateRow({
  machine,
  now,
  tags,
  expanded,
  retryUpdatePending,
  runningJobKey,
  queuedJobKeys,
  failuresByJobKey,
  onToggle,
  onStartInstall,
  onRetryDaemonUpdate,
  onRecheckClis,
}: MachineUpdateRowProps) {
  const { host } = machine;
  const providerRoster = useSystemProviders().data;
  const items = machineProviderItems(machine, {
    runningJobKey,
    queuedJobKeys,
    failuresByJobKey,
  });
  const outdated = items.filter((item) => item.issue !== null);
  const startable = items.filter(itemIsStartable);
  const daemon = machineDaemonState(machine, now);
  const expandable = items.length > 0;
  const detailId = `updates-machine-detail-${host.id}`;
  const providerInfoFor = (provider: string) =>
    providerRoster?.find((candidate) => candidate.id === provider);
  return (
    <div data-updates-machine={host.id}>
      <div
        className={cn(
          "relative grid min-h-12 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3.5 text-sm",
          expandable && "hover:bg-state-hover",
        )}
      >
        <span className="flex min-w-0 items-start gap-3">
          <span className="flex h-5 w-6 shrink-0 items-center justify-center">
            <Icon
              aria-hidden
              name={persistentHostIconName(host)}
              className="size-4 text-muted-foreground"
            />
          </span>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {expandable ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={detailId}
                className="min-w-0 cursor-pointer truncate rounded-sm text-left font-medium text-foreground after:absolute after:inset-0 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                onClick={onToggle}
              >
                {host.name}
              </button>
            ) : (
              <span className="min-w-0 truncate font-medium text-foreground">
                {host.name}
              </span>
            )}
            {tags.map((tag) => (
              <span
                key={tag}
                data-machine-tag
                className="shrink-0 text-xs text-subtle-foreground"
              >
                {tag}
              </span>
            ))}
          </span>
        </span>
        <span className="relative z-10 flex h-5 min-w-0 items-center justify-end gap-2">
          <MachineRowNote
            machine={machine}
            daemon={daemon}
            items={items}
            retryUpdatePending={retryUpdatePending}
            onStartInstall={onStartInstall}
            onRetryDaemonUpdate={onRetryDaemonUpdate}
            onRecheckClis={onRecheckClis}
          />
          {outdated.length === 0 ? null : (
            <span
              data-provider-pile
              className="flex shrink-0 items-center pl-1"
            >
              {outdated.map((item) => (
                <ProviderAvatar
                  key={item.provider}
                  item={item}
                  providerInfo={providerInfoFor(item.provider)}
                  onToggle={onToggle}
                />
              ))}
            </span>
          )}
        </span>
      </div>
      {expanded && expandable ? (
        <div
          id={detailId}
          data-updates-machine-detail
          className="border-t border-border-seam bg-muted/25 py-2 pr-4 pl-[3.25rem]"
        >
          {items.map((item) => (
            <ProviderDetailRow
              key={item.provider}
              hostName={host.name}
              item={item}
              providerInfo={providerInfoFor(item.provider)}
              onStart={(issue) => onStartInstall(host.id, issue)}
            />
          ))}
          {startable.length === 0 ? null : (
            <div className="flex justify-end pt-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => {
                  for (const item of startable) {
                    onStartInstall(host.id, item.issue);
                  }
                }}
              >
                Update {host.name}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

interface AutoAppUpdatePreference {
  label: string;
  checked: boolean;
  onCheckedChange: (enabled: boolean) => void;
}

const SHOW_PROVIDER_CLI_UPDATES_LABEL =
  "Show provider CLI updates in the sidebar";

export function UpdatePreferencesSection({
  autoAppUpdate,
  showProviderCliUpdates,
  onShowProviderCliUpdatesChange,
}: {
  autoAppUpdate: AutoAppUpdatePreference | null;
  showProviderCliUpdates: boolean;
  onShowProviderCliUpdatesChange: (show: boolean) => void;
}) {
  return (
    <SettingsSection title="Update preferences">
      <div className="space-y-5">
        {autoAppUpdate === null ? null : (
          <SettingsWithControl
            label={autoAppUpdate.label}
            description="Checks every hour and restarts bb into a new version once no thread has run for 15 minutes."
          >
            <Switch
              checked={autoAppUpdate.checked}
              onCheckedChange={autoAppUpdate.onCheckedChange}
              aria-label={autoAppUpdate.label}
            />
          </SettingsWithControl>
        )}
        <SettingsWithControl
          label={SHOW_PROVIDER_CLI_UPDATES_LABEL}
          description="Turn this off if your agent CLIs are updated outside bb. This page still lists their updates."
        >
          <Switch
            checked={showProviderCliUpdates}
            onCheckedChange={onShowProviderCliUpdatesChange}
            aria-label={SHOW_PROVIDER_CLI_UPDATES_LABEL}
          />
        </SettingsWithControl>
      </div>
    </SettingsSection>
  );
}

export function MobileAppUpdateRow({
  install,
  androidRelease,
  checkingAndroidRelease,
}: {
  install: MobileAppInstall;
  androidRelease: SystemMobileAppReleasesResponse["android"];
  checkingAndroidRelease: boolean;
}) {
  const newerAndroidBuild =
    install.platform === "android" &&
    androidRelease !== null &&
    install.androidVersionCode !== null &&
    install.androidVersionCode < androidRelease.versionCode
      ? `build ${String(androidRelease.versionCode)}`
      : null;
  const openDownload = () => openUrlInExternalBrowser(install.downloadUrl);
  return (
    <div data-updates-domain="mobile-app">
      <UpdatesRow
        name="Mobile"
        note={
          install.updateNeeded
            ? `${RECOMMENDED_MOBILE_APP.updateReason} ${RECOMMENDED_MOBILE_APP.updateBenefit}`
            : install.platform === "ios"
              ? "TestFlight installs new versions of the bb app."
              : null
        }
        leading={
          <span data-bb-update-role="mobile-app" aria-hidden>
            <MobilePlatformIcon platform={install.platform} />
          </span>
        }
        actions={
          <RowActions>
            {install.updateNeeded ? (
              <RowStateControl
                state="update-available"
                buttonLabel="Get the latest app"
                actionLabel="Open the bb app download"
                onClick={openDownload}
              />
            ) : newerAndroidBuild !== null ? (
              <RowStateControl
                state="update-available"
                actionIcon="Download"
                actionLabel="Download the latest Android app"
                actionTooltip="Download"
                onClick={openDownload}
              />
            ) : install.platform === "ios" ? (
              <UpdateActionButton
                label="Open the bb app in TestFlight"
                icon="ExternalLink"
                iconPosition="end"
                visibleLabel="Open TestFlight"
                className="-ml-2.5 @min-[24rem]/update-row:ml-0"
                onClick={openDownload}
              />
            ) : checkingAndroidRelease ? (
              <RowStateControl live state="in-progress" />
            ) : androidRelease === null ||
              install.androidVersionCode === null ? (
              <RowStateControl state="latest-unknown" />
            ) : (
              <RowStateControl state="up-to-date" />
            )}
          </RowActions>
        }
      >
        <RowMetadata current={install.label} latest={newerAndroidBuild} />
      </UpdatesRow>
    </div>
  );
}

export function BbUpdatesCard({ children }: { children: ReactNode }) {
  return (
    <section aria-label="bb" data-updates-domain="bb">
      <SettingsSection title="bb" bodyClassName="overflow-hidden p-0">
        <div className="divide-y divide-border">{children}</div>
      </SettingsSection>
    </section>
  );
}

function pluralMachines(count: number): string {
  return `${count} machine${count === 1 ? "" : "s"}`;
}

function quietFleetSummary(machines: readonly UpdateInventoryMachine[]): {
  message: string;
  checking: boolean;
} {
  const connected = machines.filter(
    (machine) => machine.host.status === "connected",
  );
  const offline = machines.length - connected.length;
  if (connected.some((machine) => machine.statusPending)) {
    return { message: "Checking for updates…", checking: true };
  }
  if (connected.length === 0) {
    return {
      message:
        machines.length === 1
          ? `${machines[0]?.host.name} is offline.`
          : `All ${pluralMachines(machines.length)} are offline.`,
      checking: false,
    };
  }
  const scope =
    machines.length === 1
      ? `on ${connected[0]?.host.name}`
      : offline === 0
        ? `on all ${pluralMachines(connected.length)}`
        : `on ${pluralMachines(connected.length)}`;
  return {
    message: `Nothing to update ${scope}.${offline === 0 ? "" : ` ${offline} offline.`}`,
    checking: false,
  };
}

function BulkUpdateProgress({ remainingJobs }: { remainingJobs: number }) {
  const [batch, setBatch] = useState({ total: 0, remaining: 0 });
  if (batch.remaining !== remainingJobs) {
    setBatch({
      total:
        remainingJobs === 0
          ? 0
          : batch.remaining === 0
            ? remainingJobs
            : batch.total + Math.max(0, remainingJobs - batch.remaining),
      remaining: remainingJobs,
    });
  }
  if (remainingJobs === 0) {
    return null;
  }
  return (
    <span
      role="status"
      data-updates-progress
      className="flex h-7 items-center gap-1.5 text-xs text-subtle-foreground"
    >
      <ActivityMotion
        motion="spin"
        icon="Loading"
        iconClassName="size-3.5"
        aria-hidden
      />
      {batch.total > 1 && batch.remaining === remainingJobs
        ? `Updating ${batch.total - remainingJobs + 1} of ${batch.total}`
        : "Updating"}
    </span>
  );
}

interface ProviderCliUpdatesSectionProps extends ProviderCliJobState {
  machines: readonly UpdateInventoryMachine[];
  machinesLoading: boolean;
  settled: boolean;
  now: number;
  localDaemonHostId: string | null;
  serverHostId: string | null;
  retryPendingHostId: string | null;
  onStartInstall: (hostId: string, issue: ProviderCliActionableIssue) => void;
  onRetryDaemonUpdate: (hostId: string) => void;
  onRetryAllDaemonUpdates: (hostIds: string[]) => void;
  onRecheckClis: (hostId: string) => void;
}

export function ProviderCliUpdatesSection({
  machines,
  machinesLoading,
  settled,
  now,
  localDaemonHostId,
  serverHostId,
  retryPendingHostId,
  runningJobKey,
  queuedJobKeys,
  failuresByJobKey,
  onStartInstall,
  onRetryDaemonUpdate,
  onRetryAllDaemonUpdates,
  onRecheckClis,
}: ProviderCliUpdatesSectionProps) {
  const [expandedHostIds, setExpandedHostIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [showAll, setShowAll] = useState(false);
  const jobs = { runningJobKey, queuedJobKeys, failuresByJobKey };

  const remainingJobs = (runningJobKey === null ? 0 : 1) + queuedJobKeys.size;

  const attention = machines.filter((machine) =>
    machineNeedsAttention(machine, now),
  );
  const quiet = machines.filter(
    (machine) => !machineNeedsAttention(machine, now),
  );
  const listed = showAll ? [...attention, ...quiet] : attention;
  const startable = machines.flatMap((machine) =>
    machineProviderItems(machine, jobs)
      .filter(itemIsStartable)
      .map((item) => ({ hostId: machine.host.id, issue: item.issue })),
  );
  const stalledHostIds = machines
    .filter((machine) => machineDaemonState(machine, now) === "stalled")
    .map((machine) => machine.host.id);

  const updateAllButton =
    remainingJobs === 0 && startable.length > 0 ? (
      <UpdateActionButton
        label={`Update all ${startable.length} CLI tool${startable.length === 1 ? "" : "s"}`}
        tooltipLabel="Update all"
        icon={UPDATE_ACTION_ICON}
        visibleLabel="Update all"
        variant="default"
        onClick={() => {
          for (const { hostId, issue } of startable) {
            onStartInstall(hostId, issue);
          }
        }}
      />
    ) : null;
  const retryAllButton =
    stalledHostIds.length > BULK_RETRY_THRESHOLD ? (
      <UpdateActionButton
        label={`Update all ${stalledHostIds.length} machines now`}
        visibleLabel="Retry all"
        icon="RotateCcw"
        iconPosition="end"
        variant="default"
        className="font-medium"
        onClick={() => onRetryAllDaemonUpdates(stalledHostIds)}
      />
    ) : null;
  const bulkActions =
    settled &&
    (retryAllButton !== null ||
      updateAllButton !== null ||
      remainingJobs > 0) ? (
      <div
        role="toolbar"
        aria-label="Bulk update actions"
        className="flex min-h-7 flex-wrap items-center justify-end gap-2"
      >
        <BulkUpdateProgress remainingJobs={remainingJobs} />
        {retryAllButton}
        {updateAllButton}
      </div>
    ) : (
      <div aria-hidden data-updates-actions-slot="" className="min-h-7" />
    );

  const awaitingMachines =
    !settled || (machinesLoading && machines.length === 0);
  const summary = awaitingMachines
    ? { message: "Checking for updates…", checking: true }
    : quietFleetSummary(quiet);
  return (
    <div data-updates-domain="provider-clis" className="space-y-2">
      <SettingsSection
        action={bulkActions}
        actionPlacement="inline"
        bodyClassName="overflow-hidden p-0"
        title="Provider CLIs"
      >
        {machines.length === 0 && !awaitingMachines ? (
          <ResourceListState state="empty" message="No machines available." />
        ) : awaitingMachines || listed.length === 0 ? (
          <div
            data-updates-summary
            className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm text-muted-foreground"
          >
            <span className="flex h-5 w-6 shrink-0 items-center justify-center">
              <ActivityMotion
                motion="spin"
                active={summary.checking}
                icon={summary.checking ? "Loading" : "CircleCheck"}
                className="text-input"
                iconClassName="size-4"
                aria-hidden
              />
            </span>
            {summary.message}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {listed.map((machine) => {
              const hostId = machine.host.id;
              const tags = [
                hostId === serverHostId ? "Server" : null,
                machines.length > 1 && hostId === localDaemonHostId
                  ? "This machine"
                  : null,
              ].filter((tag): tag is string => tag !== null);
              return (
                <MachineUpdateRow
                  key={hostId}
                  machine={machine}
                  now={now}
                  tags={tags}
                  expanded={expandedHostIds.has(hostId)}
                  retryUpdatePending={retryPendingHostId === hostId}
                  runningJobKey={runningJobKey}
                  queuedJobKeys={queuedJobKeys}
                  failuresByJobKey={failuresByJobKey}
                  onToggle={() => {
                    setExpandedHostIds((current) => {
                      const next = new Set(current);
                      if (!next.delete(hostId)) {
                        next.add(hostId);
                      }
                      return next;
                    });
                  }}
                  onStartInstall={onStartInstall}
                  onRetryDaemonUpdate={onRetryDaemonUpdate}
                  onRecheckClis={onRecheckClis}
                />
              );
            })}
          </div>
        )}
      </SettingsSection>
      {awaitingMachines || quiet.length === 0 ? null : (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-subtle-foreground">
          {attention.length === 0 ? null : (
            <span>
              {quiet.length === 1
                ? "1 other machine has nothing to update"
                : `${quiet.length} other machines have nothing to update`}
            </span>
          )}
          <button
            type="button"
            aria-expanded={showAll}
            className="cursor-pointer rounded-sm underline decoration-border underline-offset-4 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => setShowAll((current) => !current)}
          >
            {showAll
              ? attention.length === 0
                ? "Hide machines"
                : "Hide"
              : attention.length === 0
                ? "Show machines"
                : "Show all"}
          </button>
        </p>
      )}
    </div>
  );
}

function pluginDisplayName(item: UpdateInventoryPlugin): string {
  return item.plugin.name ?? item.plugin.id;
}

function blockedPluginReason(
  item: Extract<UpdateInventoryPlugin, { kind: "blocked" }>,
): string {
  const version = item.version;
  return item.reasons.length === 0
    ? `${version} isn’t compatible with this bb`
    : `${version}: ${item.reasons.join("; ")}`;
}

function PluginUpdateRow({
  item,
  updating,
  onStartUpdate,
}: {
  item: UpdateInventoryPlugin;
  updating: boolean;
  onStartUpdate: (pluginId: string) => void;
}) {
  const { plugin } = item;
  const name = pluginDisplayName(item);
  const failure =
    item.kind === "update" ? (plugin.update.lastFailure ?? null) : null;
  return (
    <div
      data-plugin-update-row={plugin.id}
      className="grid min-h-12 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-4 py-3.5 text-sm"
    >
      <Link
        to={getPluginDetailRoutePath({
          pluginId: plugin.id,
          view: "installed",
        })}
        className="flex min-w-0 items-start gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex h-5 w-6 shrink-0 items-center justify-center">
          <PluginIcon
            pluginId={plugin.id}
            icon={plugin.icon}
            compactIconUrl={plugin.iconUrl}
            className="size-4 text-muted-foreground"
          />
        </span>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="min-w-0 truncate font-medium text-foreground">
            {name}
          </span>
          <RowVersions
            current={plugin.version}
            latest={item.kind === "update" ? item.version : null}
          />
          {item.kind === "blocked" ? (
            <span className="basis-full text-xs break-words text-subtle-foreground">
              {blockedPluginReason(item)}
            </span>
          ) : null}
        </span>
      </Link>
      <RowActions>
        {updating ? (
          <RowStateControl live state="in-progress" />
        ) : item.kind === "blocked" ? (
          <span className="text-xs font-semibold text-subtle-foreground">
            Blocked
          </span>
        ) : failure !== null ? (
          <>
            <FailureIndicator
              reason={
                failure.detail.length > 0
                  ? failure.detail
                  : `bb couldn’t activate ${failure.label} and restored ${plugin.version}.`
              }
            />
            <RowStateControl
              state="failed"
              actionIcon={RETRY_ACTION_ICON as IconName}
              actionLabel={`Retry ${name} update to ${item.version}`}
              actionTooltip="Retry"
              onClick={() => onStartUpdate(plugin.id)}
            />
          </>
        ) : (
          <RowStateControl
            state="update-available"
            actionLabel={`Update ${name} to ${item.version}`}
            buttonLeading={
              <Icon aria-hidden name={UPDATE_ACTION_ICON} className="size-3" />
            }
            buttonLabel="Update"
            onClick={() => onStartUpdate(plugin.id)}
          />
        )}
      </RowActions>
    </div>
  );
}

interface PluginUpdatesSectionProps {
  plugins: UpdateInventoryPlugins;
  updatingPluginIds: ReadonlySet<string>;
  checking: boolean;
  onStartUpdates: (pluginIds: string[]) => void;
}

export function PluginUpdatesSection({
  plugins,
  updatingPluginIds,
  checking,
  onStartUpdates,
}: PluginUpdatesSectionProps) {
  const remainingJobs = updatingPluginIds.size;
  const startable = plugins.items
    .filter((item) => item.kind === "update")
    .map((item) => item.plugin.id);
  const bulkActions =
    remainingJobs === 0 && startable.length === 0 ? (
      <div aria-hidden data-updates-actions-slot="" className="min-h-7" />
    ) : (
      <div
        role="toolbar"
        aria-label="Bulk plugin update actions"
        className="flex min-h-7 flex-wrap items-center justify-end gap-2"
      >
        <BulkUpdateProgress remainingJobs={remainingJobs} />
        {remainingJobs > 0 ? null : (
          <UpdateActionButton
            label={`Update all ${startable.length} plugin${startable.length === 1 ? "" : "s"}`}
            tooltipLabel="Update all"
            icon={UPDATE_ACTION_ICON}
            visibleLabel="Update all"
            variant="default"
            onClick={() => onStartUpdates(startable)}
          />
        )}
      </div>
    );
  return (
    <div data-updates-domain="plugins">
      <SettingsSection
        action={bulkActions}
        actionPlacement="inline"
        bodyClassName="overflow-hidden p-0"
        title="Plugins"
      >
        {plugins.items.length === 0 ? (
          <div
            data-updates-summary
            className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm text-muted-foreground"
          >
            <span className="flex h-5 w-6 shrink-0 items-center justify-center">
              <ActivityMotion
                motion="spin"
                active={checking}
                icon={checking ? "Loading" : "CircleCheck"}
                className="text-input"
                iconClassName="size-4"
                aria-hidden
              />
            </span>
            {checking
              ? "Checking for updates…"
              : plugins.trackedCount === 0
                ? "No installed plugins track updates."
                : plugins.trackedCount === 1
                  ? "Nothing to update for 1 plugin."
                  : `Nothing to update across ${plugins.trackedCount} plugins.`}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {plugins.items.map((item) => (
              <PluginUpdateRow
                key={item.plugin.id}
                item={item}
                updating={updatingPluginIds.has(item.plugin.id)}
                onStartUpdate={(pluginId) => onStartUpdates([pluginId])}
              />
            ))}
          </div>
        )}
      </SettingsSection>
    </div>
  );
}

function desktopRowNeedsAttention(desktopInfo: BbDesktopInfo | null): boolean {
  if (desktopInfo === null) {
    return false;
  }
  if (
    desktopInfo.updateAvailable ||
    desktopInfo.updateDownloaded ||
    desktopInfo.downloadState === "downloading" ||
    desktopInfo.downloadState === "failed"
  ) {
    return true;
  }
  return (
    desktopInfo.latestVersion === null && desktopInfo.lastCheckedAt !== null
  );
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function resolveReleaseNotesVersion(input: ReleaseVersionInput): string | null {
  const target = resolveReleaseUpdateVersion(input);
  if (target !== null) {
    return target;
  }
  const installed = input.isDesktop
    ? (input.desktopInfo?.version ?? null)
    : (input.appUpdate?.current.version ??
      input.systemVersion?.currentVersion ??
      null);
  return installed !== null &&
    (isReleaseVersion(installed) || nightlyBaseVersion(installed) !== null)
    ? installed
    : null;
}

type ReleaseNotesRow = "server" | "desktop";

const RELEASE_NOTES_PANEL_IDS: Record<ReleaseNotesRow, string> = {
  server: "updates-release-notes-server",
  desktop: "updates-release-notes-desktop",
};

export function UpdatesSettingsSection() {
  const queryClient = useQueryClient();
  const inventory = useUpdateInventory();
  const { localDaemonHostId } = useHostDaemon();
  const serverPrimaryHostId = useSystemConfig().data?.primaryHostId ?? null;
  const { desktopApi, desktopInfo, isDesktop } = useDesktopUpdateInfo();
  const retryHostUpdate = useRetryHostUpdate();
  const isChecking = useSyncExternalStore(
    subscribeAppUpdateCheck,
    getAppUpdateCheckSnapshot,
  );
  const now = useNow(30_000);
  const { failuresByJobKey, queuedJobKeys, runningJobKey, startInstall } =
    useProviderCliInstallRunner();
  const appUpdateStatus = useAppUpdateStatus();
  const appUpdateStart = useStartAppUpdate();
  const setAutoAppUpdate = useSetAutoAppUpdate();
  const [showProviderCliUpdates, setShowProviderCliUpdates] = useAtom(
    showProviderCliUpdatesAtom,
  );
  const cancelScheduledAppUpdate = useCancelScheduledAppUpdate();
  const appUpdate = appUpdateStatus.data;
  const [openReleaseNotes, setOpenReleaseNotes] =
    useState<ReleaseNotesRow | null>(null);
  const mobileAppReleases = useMobileAppReleases({
    enabled: inventory.mobileApp?.platform === "android",
  });
  const pluginUpdateCheck = usePluginUpdateCheck(null, {
    enabled: inventory.plugins !== null,
  });
  const updatingPluginIds = new Set(
    (usePluginUpdateJobs().data ?? [])
      .filter(isActivePluginUpdateJob)
      .map((job) => job.pluginId),
  );

  const startPluginUpdates = useStartPluginUpdates(inventory.plugins);

  const connectedHostIds = inventory.machines
    .filter((machine) => machine.host.status === "connected")
    .map((machine) => machine.host.id);

  function handleCheckForUpdates(): void {
    startAppUpdateCheck(async () => {
      const [appCheck, appUpdateCheck, desktopCheck] = await Promise.allSettled(
        [
          sdk.system.version({ force: true }),
          sdk.system.appUpdate({ force: true }),
          desktopApi?.checkForUpdates(),
        ],
      );
      if (appUpdateCheck.status === "fulfilled") {
        hydrateAppUpdateStatus({ queryClient, status: appUpdateCheck.value });
      }
      if (appCheck.status === "rejected") {
        throw appCheck.reason;
      }
      hydrateSystemVersionCache({ queryClient, version: appCheck.value });
      if (desktopCheck.status === "rejected") {
        throw desktopCheck.reason;
      }
      await Promise.all(
        connectedHostIds.map((hostId) =>
          refreshHostProviderCliStatus({ queryClient, hostId }),
        ),
      );
    });
  }

  const hostsSettled = !inventory.isLoading;
  const checkedOnLoad = useRef(false);
  const [initialCheckRequested, setInitialCheckRequested] = useState(false);
  useEffect(() => {
    if (checkedOnLoad.current || !hostsSettled) {
      return;
    }
    checkedOnLoad.current = true;
    handleCheckForUpdates();
    setInitialCheckRequested(true);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [hostsSettled]);

  const appUpdateVisible =
    desktopInfo?.updateAvailable === true ||
    inventory.systemVersion?.updateAvailable === true ||
    inventory.appUpdateAvailable ||
    ((appUpdate?.support.kind === "supported" ||
      appUpdate?.desktopUpdateSupported === true) &&
      (appUpdate.available !== null ||
        appUpdate.activity.phase !== "idle" ||
        pendingAppUpdateResult(appUpdate) !== null));
  const relevantFleetMachines = inventory.machines.filter(
    machineHasRelevantHealthStatus,
  );
  const hasStalledMachine = relevantFleetMachines.some(
    (machine) => machineDaemonState(machine, now) === "stalled",
  );
  const hasProviderUpdates = inventory.machines.some(
    (machine) => visibleProviderUpdateIssues(machine).length > 0,
  );
  const serverRunsSeparately =
    isDesktop &&
    !(
      appUpdate !== undefined &&
      isDesktopOwnedServer(appUpdate) &&
      localDaemonHostId !== null &&
      localDaemonHostId === serverPrimaryHostId
    );
  const hasUpdateWork =
    appUpdateVisible || hasProviderUpdates || hasStalledMachine;
  const fleetIsHealthy = relevantFleetMachines.length === 0;
  const showFallbackBbStatus =
    !hasUpdateWork && !fleetIsHealthy && isDesktop && desktopInfo === null;

  const relaunchDesktop =
    desktopApi === null || showFallbackBbStatus
      ? null
      : () => {
          void desktopApi.installUpdate().catch((error) => {
            appToast.error("Relaunch failed", {
              description: checkErrorDescription(error),
            });
          });
        };
  const retryDesktop =
    desktopApi === null || showFallbackBbStatus
      ? null
      : () => {
          void desktopApi.checkForUpdates().catch((error) => {
            appToast.error("Update retry failed", {
              description: checkErrorDescription(error),
            });
          });
        };
  const useServerUpdate =
    serverRunsSeparately || appUpdate?.desktopUpdateSupported === true;
  const releaseNotesVersion = resolveReleaseNotesVersion({
    isDesktop: !useServerUpdate && isDesktop,
    desktopInfo: useServerUpdate ? null : desktopInfo,
    appUpdate,
    systemVersion: inventory.systemVersion,
  });
  const serverSourceUpdate = resolveSourceUpdateNotes(appUpdate);
  const releaseNotesVersions: Record<ReleaseNotesRow, string | null> = {
    server:
      inventory.systemVersion?.installKind === "source" &&
      serverSourceUpdate === null
        ? null
        : releaseNotesVersion,
    desktop: resolveReleaseNotesVersion({
      isDesktop: true,
      desktopInfo,
      appUpdate: undefined,
      systemVersion: undefined,
    }),
  };
  function releaseNotesToggle(row: ReleaseNotesRow): ReleaseNotesToggle | null {
    const version = releaseNotesVersions[row];
    if (version === null) {
      return null;
    }
    const expanded = openReleaseNotes === row;
    return {
      version,
      panelId: RELEASE_NOTES_PANEL_IDS[row],
      expanded,
      onToggle: () => {
        setOpenReleaseNotes(expanded ? null : row);
        if (!expanded) {
          recordReleaseNotesOpened(version, "inline");
        }
      },
    };
  }
  function releaseNotesPanel(row: ReleaseNotesRow): ReactNode {
    const version = releaseNotesVersions[row];
    return openReleaseNotes === row && version !== null ? (
      <ReleaseNotesPanel
        id={RELEASE_NOTES_PANEL_IDS[row]}
        version={version}
        sourceUpdate={row === "server" ? serverSourceUpdate : null}
      />
    ) : null;
  }
  const serverAppRow = (
    <BbAppUpdateRows
      name="Server"
      systemVersion={inventory.systemVersion}
      appUpdate={
        useServerUpdate || desktopInfo === null ? appUpdate : undefined
      }
      applyPending={appUpdateStart.pending}
      cancelScheduledPending={cancelScheduledAppUpdate.isPending}
      desktopInfo={useServerUpdate ? null : desktopInfo}
      isDesktop={!useServerUpdate && isDesktop}
      isChecking={isChecking}
      onApplyAppUpdate={appUpdateStart.start}
      onCancelScheduledAppUpdate={() => cancelScheduledAppUpdate.mutate()}
      onRetryAppCheck={handleCheckForUpdates}
      onShowAppUpdateResult={openAppUpdateResultDetails}
      onRelaunchDesktop={useServerUpdate ? null : relaunchDesktop}
      onRetryDesktop={useServerUpdate ? null : retryDesktop}
      releaseNotes={releaseNotesToggle("server")}
    />
  );
  const desktopClientRow = (
    <BbAppUpdateRows
      name="Desktop"
      systemVersion={undefined}
      desktopInfo={desktopInfo}
      isDesktop={isDesktop}
      isChecking={isChecking}
      onRetryAppCheck={handleCheckForUpdates}
      onRelaunchDesktop={relaunchDesktop}
      onRetryDesktop={retryDesktop}
      releaseNotes={releaseNotesToggle("desktop")}
    />
  );

  function retryDaemonUpdate(hostId: string): void {
    retryHostUpdate.mutate(hostId, {
      onSuccess: () => {
        const machine = inventory.machines.find(
          (candidate) => candidate.host.id === hostId,
        );
        appToast.success(
          `Retrying the update on ${machine?.host.name ?? "the requested machine"}`,
        );
      },
    });
  }

  function retryAllStalledDaemonUpdates(hostIds: string[]): void {
    for (const hostId of hostIds) {
      retryHostUpdate.mutate(hostId);
    }
    appToast.success(`Retrying the update on ${hostIds.length} machines`);
  }

  const providerStatusesSettled =
    !inventory.isLoading &&
    initialCheckRequested &&
    !isChecking &&
    inventory.machines.every((machine) => !machine.statusPending);
  const [
    ,
    showProviderClis,
    providerClisSettled,
    showPlugins,
    showPreferences,
  ] = useTopDownReveal([
    {
      key: "bb",
      ready: !inventory.isLoading && !appUpdateStatus.isPending,
    },
    { key: "provider-clis", ready: providerStatusesSettled },
    { key: "provider-clis-body", ready: true },
    {
      key: "plugins",
      ready:
        !inventory.pluginsLoading &&
        (inventory.plugins === null || !pluginUpdateCheck.isFetching),
    },
    { key: "preferences", ready: true },
  ]);

  return (
    <div className="space-y-6">
      <BbUpdatesCard>
        {serverRunsSeparately && desktopRowNeedsAttention(desktopInfo) ? (
          <>
            {desktopClientRow}
            {releaseNotesPanel("desktop")}
          </>
        ) : null}
        {serverAppRow}
        {releaseNotesPanel("server")}
        {inventory.mobileApp === null ? null : (
          <MobileAppUpdateRow
            install={inventory.mobileApp}
            androidRelease={mobileAppReleases.data?.android ?? null}
            checkingAndroidRelease={mobileAppReleases.isLoading}
          />
        )}
      </BbUpdatesCard>

      {showProviderClis ? (
        <ProviderCliUpdatesSection
          machines={inventory.machines}
          machinesLoading={inventory.isLoading}
          settled={providerClisSettled}
          now={now}
          localDaemonHostId={localDaemonHostId}
          serverHostId={serverPrimaryHostId}
          retryPendingHostId={
            retryHostUpdate.isPending
              ? (retryHostUpdate.variables ?? null)
              : null
          }
          runningJobKey={runningJobKey}
          queuedJobKeys={queuedJobKeys}
          failuresByJobKey={failuresByJobKey}
          onStartInstall={(hostId, issue) => startInstall({ hostId, issue })}
          onRetryDaemonUpdate={retryDaemonUpdate}
          onRetryAllDaemonUpdates={retryAllStalledDaemonUpdates}
          onRecheckClis={(hostId) => {
            void refreshHostProviderCliStatus({ queryClient, hostId });
          }}
        />
      ) : null}
      {!showPlugins || inventory.plugins === null ? null : (
        <PluginUpdatesSection
          plugins={inventory.plugins}
          updatingPluginIds={updatingPluginIds}
          checking={pluginUpdateCheck.isFetching}
          onStartUpdates={startPluginUpdates}
        />
      )}
      {showPreferences ? (
        <UpdatePreferencesSection
          autoAppUpdate={
            appUpdate !== undefined &&
            (appUpdate.support.kind === "supported" ||
              appUpdate.desktopUpdateSupported === true)
              ? {
                  label: serverRunsSeparately
                    ? "Restart and update the server automatically"
                    : "Restart and update bb automatically",
                  checked: setAutoAppUpdate.isPending
                    ? (setAutoAppUpdate.variables ?? appUpdate.autoUpdate)
                    : appUpdate.autoUpdate,
                  onCheckedChange: (enabled) =>
                    setAutoAppUpdate.mutate(enabled),
                }
              : null
          }
          showProviderCliUpdates={showProviderCliUpdates}
          onShowProviderCliUpdatesChange={setShowProviderCliUpdates}
        />
      ) : null}
      {appUpdateStart.confirmDialog}
    </div>
  );
}
