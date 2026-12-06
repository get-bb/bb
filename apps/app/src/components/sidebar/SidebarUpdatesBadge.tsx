import { useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { Link } from "react-router-dom";
import type { ProviderInfo } from "@bb/domain";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@bb/shared-ui/hover-card";
import { Icon } from "@bb/shared-ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@bb/shared-ui/popover";
import { useResponsiveOverlayBehavior } from "@bb/shared-ui/responsive-overlay";
import { cn } from "@bb/shared-ui/lib/utils";
import { formatAppUpdateRevision } from "@/components/app-update/app-update-presentation";
import type { AppUpdateConfirmDialogProps } from "@/components/app-update/AppUpdateConfirmDialog";
import { useStartAppUpdate } from "@/components/app-update/useStartAppUpdate";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import { resolveReleaseUpdateVersion } from "@/components/settings/release-notes-model";
import { SIDEBAR_FOOTER_ACTION_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar.js";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { usePluginUpdateJobs } from "@/hooks/queries/plugin-update-job-queries";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { useMachineAttention } from "@/hooks/useMachineAttention";
import { useStartPluginUpdates } from "@/hooks/useStartPluginUpdates";
import { useUpdateInventory } from "@/hooks/useUpdateInventory";
import { defineSplit, type SplitIntentProps } from "@/lib/define-split";
import {
  buildSidebarUpdateModel,
  sidebarUpdateButtonLabel,
  type SidebarBbUpdate,
  type SidebarUpdateModel,
} from "./sidebar-update-model";
import type { SidebarUpdateCardProps } from "./SidebarUpdateCard";
import {
  showProviderCliUpdatesAtom,
  skippedSidebarUpdatesAtom,
} from "./sidebar-update-preferences";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";

const AppUpdateConfirmDialog = defineSplit<AppUpdateConfirmDialogProps>({
  id: "app-update-confirm-dialog",
  tier: "intent",
  load: () =>
    import("@/components/app-update/AppUpdateConfirmDialog").then(
      (module) => module.AppUpdateConfirmDialog,
    ),
  loading: () => null,
  mountWhen: (props) => props.runningThreadCount !== null,
  keepMounted: true,
});

const SidebarUpdateCard = defineSplit<SidebarUpdateCardProps>({
  id: "sidebar-update-card",
  tier: "intent",
  load: () =>
    import("./SidebarUpdateCard").then((module) => module.SidebarUpdateCard),
  loading: SidebarUpdateCardLoading,
});

function SidebarUpdateCardLoading({ model }: SidebarUpdateCardProps) {
  return (
    <div className="flex items-center gap-3 text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">
        {sidebarUpdateButtonLabel(model)}
      </span>
      <Icon name="Loading" className="size-3 animate-spin" />
    </div>
  );
}

interface SidebarUpdatesBadgeProps {
  onNavigate?: () => void;
}

export function SidebarUpdatesBadge({ onNavigate }: SidebarUpdatesBadgeProps) {
  const inventory = useUpdateInventory();
  const showProviderCliUpdates = useAtomValue(showProviderCliUpdatesAtom);
  const [skippedFingerprints, setSkippedFingerprints] = useAtom(
    skippedSidebarUpdatesAtom,
  );
  const providers = useSystemProviders().data;
  const appUpdate = useAppUpdateStatus().data;
  const { desktopApi, isDesktop } = useDesktopUpdateInfo();
  const providerJobs = useProviderCliInstallRunner();
  const pluginJobs = usePluginUpdateJobs().data ?? [];
  const startPluginUpdates = useStartPluginUpdates(inventory.plugins);
  const appUpdateStart = useStartAppUpdate();
  const machineAttention = useMachineAttention(
    inventory.machines.map((machine) => machine.host),
    inventory.isLoading,
  );

  const serverCanApply =
    appUpdate !== undefined &&
    appUpdate.available !== null &&
    appUpdate.blocked === null &&
    (appUpdate.support.kind === "supported" ||
      appUpdate.desktopUpdateSupported === true);
  const desktopCanRelaunch =
    inventory.desktopUpdateReady && desktopApi !== null;
  const bbNeedsAttention =
    inventory.appUpdateAvailable || inventory.desktopUpdateReady;
  const bb: SidebarBbUpdate | null =
    bbNeedsAttention || serverCanApply
      ? {
          version:
            appUpdate?.available != null
              ? formatAppUpdateRevision(appUpdate.available)
              : resolveReleaseUpdateVersion({
                  isDesktop,
                  desktopInfo: inventory.desktopInfo,
                  appUpdate,
                  systemVersion: inventory.systemVersion,
                }),
          currentVersion:
            appUpdate !== undefined
              ? formatAppUpdateRevision(appUpdate.current)
              : (inventory.desktopInfo?.version ??
                inventory.systemVersion?.currentVersion ??
                null),
          installsWhenIdle: serverCanApply && appUpdate.autoUpdate,
          restarting:
            appUpdate !== undefined && appUpdate.activity.phase !== "idle",
          canRestart: serverCanApply || desktopCanRelaunch,
        }
      : null;
  const model = buildSidebarUpdateModel({
    bb,
    bbFingerprint:
      bb === null || !bbNeedsAttention
        ? null
        : `bb:${appUpdate?.available?.version ?? bb.version ?? "unknown"}`,
    skippedFingerprints,
    machines: inventory.machines,
    plugins: inventory.plugins,
    showProviderCliUpdates,
    providerJobs,
    pluginJobs,
  });

  function updateAll(): void {
    const pluginIds: string[] = [];
    for (const row of model.rows) {
      if (row.kind === "provider") {
        if (row.start !== null) providerJobs.startInstall(row.start);
      } else if (row.startable) {
        pluginIds.push(row.pluginId);
      }
    }
    if (pluginIds.length > 0) startPluginUpdates(pluginIds);
  }

  function restartBb(): void {
    if (serverCanApply) {
      appUpdateStart.start();
    } else if (desktopApi !== null) {
      void desktopApi.installUpdate();
    }
  }

  return (
    <>
      {machineAttention.label !== null ? (
        <SidebarMenuItem className="ml-auto shrink-0">
          <SidebarMenuButton
            asChild
            aria-label={machineAttention.label}
            tooltip={{
              children: machineAttention.label,
              hidden: false,
              side: "top",
            }}
            className={cn(
              SIDEBAR_FOOTER_ACTION_CLASS,
              "text-warning-text hover:text-warning-text",
            )}
          >
            <Link
              to={getSettingsTargetPath({ section: "machines" })}
              onClick={() => {
                machineAttention.acknowledge();
                onNavigate?.();
              }}
              data-testid="sidebar-machines-attention-badge"
            >
              <Icon name="AlertTriangle" />
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : null}
      {model.visible ? (
        <SidebarMenuItem
          className={cn(
            "shrink-0",
            machineAttention.label === null && "ml-auto",
          )}
        >
          <SidebarUpdateButton
            model={model}
            providers={providers ?? null}
            restartPending={appUpdateStart.pending}
            restartIntentProps={AppUpdateConfirmDialog.intentProps}
            onNavigate={onNavigate}
            onUpdateAll={updateAll}
            onRestartBb={restartBb}
            onSkip={() => setSkippedFingerprints(model.fingerprints)}
          />
          <AppUpdateConfirmDialog {...appUpdateStart.confirm} />
        </SidebarMenuItem>
      ) : null}
    </>
  );
}

interface SidebarUpdateButtonProps {
  model: SidebarUpdateModel;
  providers: readonly ProviderInfo[] | null;
  restartPending: boolean;
  restartIntentProps: SplitIntentProps;
  onNavigate?: () => void;
  onUpdateAll: () => void;
  onRestartBb: () => void;
  onSkip: () => void;
}

export function SidebarUpdateButton({
  model,
  providers,
  restartPending,
  restartIntentProps,
  onNavigate,
  onUpdateAll,
  onRestartBb,
  onSkip,
}: SidebarUpdateButtonProps) {
  const { supportsHover } = useResponsiveOverlayBehavior();
  const [open, setOpen] = useState(false);
  const label = sidebarUpdateButtonLabel(model);
  const icon = (
    <Icon
      name={model.updating ? "Loading" : "Download"}
      className={cn(model.updating && "animate-spin")}
    />
  );
  const cardBody = (
    <SidebarUpdateCard
      model={model}
      providers={providers}
      restartPending={restartPending}
      restartIntentProps={restartIntentProps}
      onDetails={() => {
        setOpen(false);
        onNavigate?.();
      }}
      onUpdateAll={onUpdateAll}
      onRestartBb={onRestartBb}
      onSkip={() => {
        setOpen(false);
        onSkip();
      }}
    />
  );

  if (!supportsHover) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <SidebarMenuButton
            {...SidebarUpdateCard.intentProps}
            aria-label={label}
            data-testid="sidebar-update-button"
            data-updating={model.updating || undefined}
            className={UPDATE_BUTTON_CLASS}
          >
            {icon}
          </SidebarMenuButton>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          mobileTitle="Updates"
          data-testid="sidebar-update-card"
          className={UPDATE_CARD_CLASS}
        >
          {cardBody}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <HoverCard
      open={open}
      onOpenChange={setOpen}
      openDelay={150}
      closeDelay={200}
    >
      <HoverCardTrigger asChild>
        <SidebarMenuButton asChild className={UPDATE_BUTTON_CLASS}>
          <Link
            {...SidebarUpdateCard.intentProps}
            to={getSettingsTargetPath({ section: "updates" })}
            onClick={onNavigate}
            aria-label={label}
            data-testid="sidebar-update-button"
            data-updating={model.updating || undefined}
          >
            {icon}
          </Link>
        </SidebarMenuButton>
      </HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="end"
        sideOffset={8}
        hideWhenDetached
        data-testid="sidebar-update-card"
        className={UPDATE_CARD_CLASS}
      >
        {cardBody}
      </HoverCardContent>
    </HoverCard>
  );
}

const UPDATE_CARD_CLASS =
  "w-76 p-3 text-xs max-md:pointer-coarse:px-4 max-md:pointer-coarse:pb-4";

const UPDATE_BUTTON_CLASS = cn(
  SIDEBAR_FOOTER_ACTION_CLASS,
  "rounded-full bg-sidebar-accent text-sidebar-foreground [&>[data-icon-root]]:opacity-100",
  "hover:bg-sidebar-border hover:text-sidebar-foreground active:bg-sidebar-border",
);
