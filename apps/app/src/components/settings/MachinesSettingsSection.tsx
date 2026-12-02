import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { Link, useNavigate } from "react-router-dom";
import type { Host, PermissionMode } from "@bb/domain";
import type { SystemMachineProvider } from "@bb/server-contract";
import type { HostPlatform } from "@bb/host-daemon-contract";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { StaticPlaceholder } from "@/components/ui/static-placeholder";
import { createLastKnownCache } from "@/lib/last-known-cache";
import {
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  targetsResourceAction,
} from "@bb/shared-ui/resource-list";
import { AddMachineDialog } from "@/components/dialogs/AddMachineDialog";
import { AttentionBanner } from "@/components/ui/attention-banner";
import { appToast } from "@/components/ui/app-toast";
import { machineActions } from "@/components/machines/machine-actions";
import { MachineReconnectDialog } from "@/components/machines/MachineReconnectDialog";
import { MachineRemoveDialog } from "@/components/machines/MachineRemoveDialog";
import { MachineStatusDot } from "@/components/machines/MachineStatusDot";
import { MoveServerDialog } from "@/components/machines/MoveServerDialog";
import {
  machineStatusLabel,
  machineStatusTone,
} from "@/components/machines/machine-status";
import { canMoveServerHere } from "@/components/machines/server-move";
import { MachineRenameDialog } from "@/components/settings/MachineRenameDialog";
import { MachineLabel } from "@/components/machines/MachineLabel";
import {
  SettingsBadge,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import {
  useRenameHost,
  useResumeHost,
  useRetryHostCleanup,
  useRetryHostUpdate,
  useSuspendHost,
} from "@/hooks/mutations/host-mutations";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { useServerMoveStatus } from "@/hooks/queries/server-move-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { machineAttentionIssue } from "@/hooks/useMachineAttention";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { getSettingsTargetPath } from "@/components/settings/settings-sections";

const PERMISSION_MODE_PRESENTATION: Record<
  PermissionMode,
  (typeof PERMISSION_MODE_OPTIONS)[number]
> = Object.fromEntries(
  PERMISSION_MODE_OPTIONS.map((option) => [option.value, option]),
) as Record<PermissionMode, (typeof PERMISSION_MODE_OPTIONS)[number]>;

const PLATFORM_LABELS: Record<HostPlatform, string | null> = {
  darwin: "macOS",
  linux: "Linux",
  wsl: "WSL",
  win32: "Windows",
  unknown: null,
};

interface MachineRowProps {
  host: Host;
  isPrimary: boolean;
  isThisMachine: boolean;
  showServerBadge: boolean;
  platformLabel: string | null;
  projectCount: number;
  now: number;
  onRename: () => void;
  onRemove: () => void;
  onReconnect: () => void;
  onRetryUpdate: () => void;
  onSuspend: () => void;
  onResume: () => void;
  onRetryCleanup: () => void;
  canMoveServerHere: boolean;
  onMoveServerHere: () => void;
  serverMoveEnabled: boolean;
  lifecycleActionPending: boolean;
  retryUpdatePending: boolean;
  machineProvider: SystemMachineProvider | null;
}

const MACHINE_ROW_CLASS =
  "-mx-2 flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2";
const MACHINE_ROW_TEXT_CLASS = "min-w-0 flex-1 space-y-1";
const MACHINE_ROW_NAME_LINE_CLASS = "flex min-w-0 items-center gap-1.5";
const MACHINE_ROW_DETAIL_LINE_CLASS =
  "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-subtle-foreground/75";
const MACHINE_ROW_ACTIONS_CLASS = "flex shrink-0 items-center gap-1";

const machineRowCountCache = createLastKnownCache({
  prefix: "bb.settings-machine-row-count",
  version: "1",
  schema: z.number().int().min(0),
});
const MACHINE_ROW_COUNT_KEY = machineRowCountCache.key("persistent");

function MachineRowSkeleton({ count }: { count: number }) {
  return (
    <SettingsRowList>
      {Array.from({ length: count }, (_, index) => (
        <SettingsRow key={index}>
          <div
            role="status"
            aria-label="Loading machines"
            data-machine-row-skeleton=""
            className="flex min-w-0 flex-1 flex-col gap-2"
          >
            <div className={MACHINE_ROW_CLASS}>
              <div className={MACHINE_ROW_TEXT_CLASS}>
                <div className={MACHINE_ROW_NAME_LINE_CLASS}>
                  <span className="min-w-0 truncate text-sm font-medium">
                    <StaticPlaceholder className="inline-block h-3 w-24 rounded-sm align-middle" />
                  </span>
                </div>
                <div className={MACHINE_ROW_DETAIL_LINE_CLASS}>
                  <span className="min-w-0 truncate">
                    <StaticPlaceholder className="inline-block h-2.5 w-48 rounded-sm align-middle" />
                  </span>
                </div>
              </div>
              <div
                aria-hidden
                inert
                className={cn(MACHINE_ROW_ACTIONS_CLASS, "invisible")}
              >
                <ResourceOverflowMenu label="Machine actions" items={[]} />
                <ResourceRowDetailChevron />
              </div>
            </div>
          </div>
        </SettingsRow>
      ))}
    </SettingsRowList>
  );
}

export function MachineRowContent({
  host,
  isPrimary,
  isThisMachine,
  showServerBadge,
  platformLabel,
  projectCount,
  now,
  onRename,
  onRemove,
  onReconnect,
  onRetryUpdate,
  onSuspend,
  onResume,
  onRetryCleanup,
  canMoveServerHere,
  onMoveServerHere,
  serverMoveEnabled,
  lifecycleActionPending,
  retryUpdatePending,
  machineProvider,
}: MachineRowProps) {
  const navigate = useNavigate();
  const detailPath = getSettingsTargetPath({ machineId: host.id });
  const permission = PERMISSION_MODE_PRESENTATION[host.maxPermissionMode];
  const projectLabel = `${projectCount} ${projectCount === 1 ? "project" : "projects"}`;
  const connectionLabel = machineStatusLabel({ host, now });

  return (
    <SettingsRow>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div
          data-machine-row
          className={cn(
            MACHINE_ROW_CLASS,
            "group group/machine cursor-pointer transition-colors hover:bg-state-hover focus-within:bg-state-hover",
          )}
          onClick={(event) => {
            if (targetsResourceAction(event)) return;
            void navigate(detailPath);
          }}
        >
          <Link
            to={getSettingsTargetPath({ machineId: host.id })}
            aria-label={`Open ${host.name}`}
            className="flex min-w-0 flex-1 items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className={MACHINE_ROW_TEXT_CLASS}>
              <div className={MACHINE_ROW_NAME_LINE_CLASS}>
                <MachineLabel
                  host={host}
                  machineProvider={machineProvider}
                  nameClassName="text-sm font-medium text-foreground"
                />
                {isThisMachine ? (
                  <SettingsBadge>this machine</SettingsBadge>
                ) : null}
                {showServerBadge ? <SettingsBadge>server</SettingsBadge> : null}
              </div>
              <div className={MACHINE_ROW_DETAIL_LINE_CLASS}>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <MachineStatusDot tone={machineStatusTone(host)} />
                  <span className="min-w-0 truncate">{connectionLabel}</span>
                </span>
                {host.status === "connected" && host.route !== null ? (
                  <span className="truncate">via {host.route.displayName}</span>
                ) : null}
                {platformLabel === null ? null : (
                  <span className="truncate">{platformLabel}</span>
                )}
                <span className="shrink-0 tabular-nums">{projectLabel}</span>
                <span
                  className={cn(
                    "shrink-0",
                    permission.tone === "warning" && "text-warning-text",
                  )}
                >
                  {permission.label}
                </span>
              </div>
            </div>
          </Link>
          <div className={MACHINE_ROW_ACTIONS_CLASS}>
            <ResourceOverflowMenu
              label={`${host.name} actions`}
              items={machineActions({
                host,
                machineProvider,
                isPrimary,
                canMoveServerHere,
                serverMoveEnabled,
                lifecycleActionPending,
                retryUpdatePending,
                onRename,
                onReconnect,
                onRetryUpdate,
                onSuspend,
                onResume,
                onRetryCleanup,
                onMoveServerHere,
                onRemove,
              })}
            />
            <ResourceRowDetailChevron />
          </div>
        </div>
      </div>
    </SettingsRow>
  );
}

export function MachinesSettingsSection() {
  const systemConfig = useSystemConfig();
  const [openedAt] = useState(Date.now);
  const hostsQuery = useHosts({ includeCreating: true });
  const listedHostsQuery = useHosts();
  const [rememberedRowCount] = useState(
    () => machineRowCountCache.read(MACHINE_ROW_COUNT_KEY) ?? 1,
  );
  const { providers: machineProviders } = useSystemMachineProviders();
  const { localDaemonHostId, platform: localDaemonPlatform } = useHostDaemon();
  const sidebarNavigationQuery = useSidebarNavigation();
  const renameHost = useRenameHost();
  const retryHostUpdate = useRetryHostUpdate();
  const suspendHost = useSuspendHost();
  const resumeHost = useResumeHost();
  const retryHostCleanup = useRetryHostCleanup();
  const serverMoveStatus = useServerMoveStatus();
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [showAllMachines, setShowAllMachines] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Host | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Host | null>(null);
  const [reconnectTargetId, setReconnectTargetId] = useState<string | null>(
    null,
  );
  const [moveServerTarget, setMoveServerTarget] = useState<Host | null>(null);

  const hosts = hostsQuery.data ?? listedHostsQuery.data;
  const serverPrimaryHostId = systemConfig.data?.primaryHostId ?? null;
  const serverMoveEnabled = systemConfig.data?.experiments.serverMove ?? false;
  const serverMove = serverMoveStatus.data?.move ?? null;
  const projects = sidebarNavigationQuery.data?.projects;
  const projectCountByHostId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const project of projects ?? []) {
      const hostIds = new Set(project.sources.map((source) => source.hostId));
      for (const hostId of hostIds) {
        counts.set(hostId, (counts.get(hostId) ?? 0) + 1);
      }
    }
    return counts;
  }, [projects]);

  const now = Math.max(openedAt, hostsQuery.dataUpdatedAt);
  const primaryHostPlatform = systemConfig.data?.primaryHostPlatform ?? null;
  const persistentHosts = hosts?.filter((host) => host.type === "persistent");
  const attentionHosts = (hosts ?? []).flatMap((host) => {
    const issue = machineAttentionIssue(host);
    return issue === null ? [] : [{ host, issue }];
  });
  const allAttentionHostsOffline = attentionHosts.every(
    ({ issue }) => issue.offline,
  );
  const [firstAttentionHost] = attentionHosts;
  const singleAttentionHost =
    attentionHosts.length === 1 ? firstAttentionHost : undefined;
  const sandboxHosts = hosts?.filter((host) => host.type === "ephemeral");
  const visibleHosts =
    showAllMachines && sandboxHosts !== undefined
      ? [...(persistentHosts ?? []), ...sandboxHosts]
      : (persistentHosts ?? []);
  const settledRowCount = hostsQuery.data?.filter(
    (host) => host.type === "persistent",
  ).length;
  useEffect(() => {
    if (settledRowCount === undefined) return;
    if (machineRowCountCache.read(MACHINE_ROW_COUNT_KEY) === settledRowCount) {
      return;
    }
    machineRowCountCache.write(MACHINE_ROW_COUNT_KEY, settledRowCount);
  }, [settledRowCount]);
  const showThisMachineBadge = (persistentHosts?.length ?? 0) > 1;
  const hasMachineRows =
    persistentHosts !== undefined && persistentHosts.length > 0;
  const machineProviderById = useMemo(
    () =>
      new Map(
        (machineProviders ?? []).map((provider) => [provider.id, provider]),
      ),
    [machineProviders],
  );
  const renderMachineRows = (rows: readonly Host[]) => (
    <SettingsRowList>
      {rows.map((host) => (
        <MachineRowContent
          key={host.id}
          host={host}
          isPrimary={host.id === serverPrimaryHostId}
          isThisMachine={showThisMachineBadge && host.id === localDaemonHostId}
          showServerBadge={host.id === serverPrimaryHostId}
          platformLabel={
            host.id === localDaemonHostId && localDaemonPlatform !== null
              ? PLATFORM_LABELS[localDaemonPlatform]
              : host.id === serverPrimaryHostId && primaryHostPlatform !== null
                ? PLATFORM_LABELS[primaryHostPlatform]
                : null
          }
          projectCount={projectCountByHostId.get(host.id) ?? 0}
          now={now}
          onRename={() => {
            renameHost.reset();
            setRenameTarget(host);
          }}
          onRemove={() => {
            setRemoveTarget(host);
          }}
          onReconnect={() => {
            setReconnectTargetId(host.id);
          }}
          onRetryUpdate={() =>
            retryHostUpdate.mutate(host.id, {
              onSuccess: () => {
                appToast.success(`Update retry requested for ${host.name}`);
              },
            })
          }
          retryUpdatePending={
            retryHostUpdate.isPending && retryHostUpdate.variables === host.id
          }
          onSuspend={() =>
            suspendHost.mutate(host.id, {
              onSuccess: () => appToast.success(`${host.name} suspended`),
            })
          }
          onResume={() =>
            resumeHost.mutate(host.id, {
              onSuccess: () => appToast.success(`${host.name} resumed`),
            })
          }
          onRetryCleanup={() =>
            retryHostCleanup.mutate(host.id, {
              onSuccess: () =>
                appToast.success(`Cleanup retried for ${host.name}`),
            })
          }
          canMoveServerHere={
            systemConfig.data !== undefined &&
            canMoveServerHere({
              host,
              primaryHostId: serverPrimaryHostId,
              move: serverMove,
              serverMoveEnabled,
            })
          }
          onMoveServerHere={() => setMoveServerTarget(host)}
          serverMoveEnabled={serverMoveEnabled}
          lifecycleActionPending={
            (suspendHost.isPending && suspendHost.variables === host.id) ||
            (resumeHost.isPending && resumeHost.variables === host.id) ||
            (retryHostCleanup.isPending &&
              retryHostCleanup.variables === host.id)
          }
          machineProvider={
            host.machineProviderId === null
              ? null
              : (machineProviderById.get(host.machineProviderId) ?? null)
          }
        />
      ))}
    </SettingsRowList>
  );

  return (
    <>
      <SettingsSection
        title="Machines"
        bodyClassName="space-y-3 border-0 bg-transparent p-0"
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => setAddDialogOpen(true)}
          >
            <Icon name="Plus" className="size-3.5" />
            Add a machine
          </Button>
        }
      >
        {attentionHosts.length > 0 ? (
          <AttentionBanner
            title={
              singleAttentionHost !== undefined
                ? singleAttentionHost.issue.label
                : allAttentionHostsOffline
                  ? `${attentionHosts.length} machines are offline`
                  : `${attentionHosts.length} machines need attention`
            }
          >
            {singleAttentionHost !== undefined ? (
              singleAttentionHost.issue.offline ||
              singleAttentionHost.host.lifecycle.message === null ? null : (
                <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                  {singleAttentionHost.host.lifecycle.message}
                </p>
              )
            ) : (
              <ul className="space-y-2">
                {attentionHosts.map(({ host, issue }) => (
                  <li key={host.id} className="min-w-0">
                    <p className="font-medium">{host.name}</p>
                    {allAttentionHostsOffline ? null : (
                      <p className="line-clamp-2 whitespace-pre-wrap text-xs text-muted-foreground">
                        {issue.offline
                          ? "Offline"
                          : host.lifecycle.message === null
                            ? "Cleanup failed"
                            : `Cleanup failed: ${host.lifecycle.message}`}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </AttentionBanner>
        ) : null}
        <div
          role="note"
          aria-label="About the bb server"
          className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3"
        >
          <Icon
            name="Info"
            className="mt-0.5 size-4 shrink-0 text-subtle-foreground"
            aria-hidden
          />
          <div className="min-w-0 space-y-1 text-xs leading-relaxed text-subtle-foreground">
            <p className="font-medium text-foreground">How machines connect</p>
            <p>
              All your machines connect to one central bb server, where your
              threads and settings are stored. Choose a machine that can stay
              awake and online to run the server.
            </p>
            {serverMoveEnabled ? (
              <p>
                To change which machine runs the server, open the ⋯ menu on
                another machine below and choose{" "}
                <span className="font-medium text-foreground">
                  Move server here
                </span>
                .
              </p>
            ) : null}
          </div>
        </div>
        <div
          className={cn(
            "rounded-lg border border-border bg-card px-4 py-3.5",
            (hasMachineRows ||
              (hosts === undefined && rememberedRowCount > 0)) &&
              "py-2",
          )}
        >
          {hosts === undefined && rememberedRowCount > 0 ? (
            <MachineRowSkeleton count={rememberedRowCount} />
          ) : visibleHosts.length === 0 ? (
            <p className="text-sm text-subtle-foreground">No machines yet.</p>
          ) : (
            renderMachineRows(visibleHosts)
          )}
          {sandboxHosts !== undefined && sandboxHosts.length > 0 ? (
            <button
              type="button"
              aria-expanded={showAllMachines}
              onClick={() => setShowAllMachines((previous) => !previous)}
              className="-ml-1 inline-flex items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            >
              <Icon
                name="ChevronDown"
                className={cn(
                  "size-3.5 transition-transform",
                  showAllMachines && "rotate-180",
                )}
                aria-hidden
              />
              <span>
                {showAllMachines ? "Show fewer machines" : "Show all machines"}
              </span>
            </button>
          ) : null}
        </div>
      </SettingsSection>

      <AddMachineDialog open={addDialogOpen} onOpenChange={setAddDialogOpen} />

      <MachineRenameDialog
        target={renameTarget}
        pending={renameHost.isPending}
        errorMessage={
          renameHost.isError
            ? getMutationErrorMessage({
                error: renameHost.error,
                fallbackMessage: "Couldn't rename the machine.",
              })
            : null
        }
        onOpenChange={(open) => {
          if (!open && !renameHost.isPending) setRenameTarget(null);
        }}
        onRename={(host, name) =>
          renameHost.mutate(
            { hostId: host.id, name },
            { onSuccess: () => setRenameTarget(null) },
          )
        }
      />

      <MachineReconnectDialog
        target={hosts?.find((host) => host.id === reconnectTargetId) ?? null}
        onOpenChange={(open) => {
          if (!open) setReconnectTargetId(null);
        }}
      />

      <MachineRemoveDialog
        target={removeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
      />

      <MoveServerDialog
        target={moveServerTarget}
        onOpenChange={(open) => {
          if (!open) setMoveServerTarget(null);
        }}
      />
    </>
  );
}
