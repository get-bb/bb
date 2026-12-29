import { useMemo, useState, type MouseEvent } from "react";
import { toast } from "sonner";
import {
  PERMISSION_MODE_OPTIONS,
  type Host,
  type PermissionMode,
} from "@bb/domain";
import type { SystemMachineProvider } from "@bb/server-contract";
import { AttentionBanner } from "@bb/shared-ui/attention-banner";
import { Button } from "@bb/shared-ui/button";
import "@bb/shared-ui/icon-extended";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  machineAttentionIssue,
  machineStatusLabel,
  machineStatusTone,
} from "@bb/shared-ui/machine-status";
import { MachineStatusDot } from "@bb/shared-ui/machine-status-dot";
import {
  ResourceOverflowMenu,
  ResourceRowDetailChevron,
  targetsResourceAction,
} from "@bb/shared-ui/resource-list";
import { SettingsInfoNote } from "@bb/shared-ui/settings-info-note";
import {
  SettingsBadge,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import { Navigate } from "@get-bb/plugin";
import { Outlet, useService } from "@get-bb/plugin/app";
import { UrlLink } from "@get-bb/plugin/ui";
import {
  SettingsView,
  type MachineTools,
  type SettingsPageProps,
} from "../contract";
import { useSystemConfig } from "../shared/config";
import { errorText } from "../shared/error-text";
import { machineActions } from "../shared/machine-actions";
import {
  platformLabelOf,
  useAllProjects,
  useMachineLifecycle,
  useMachineList,
  useMachineProviders,
  useManagedMachineIds,
  useRetryMachineUpdate,
  useServerMoveStatus,
  useUpdateMachine,
} from "../shared/machines";
import { withQueries } from "../shared/queries";
import { canMoveServerHere } from "../shared/server-move";
import { MachineLabel } from "./machine-label";
import { MachineRemoveDialog } from "./machine-remove-dialog";
import { MachineRenameDialog } from "./machine-rename-dialog";
import { MoveServerDialog } from "./move-server-dialog";

const PERMISSION_MODE_PRESENTATION: Record<
  PermissionMode,
  (typeof PERMISSION_MODE_OPTIONS)[number]
> = Object.fromEntries(
  PERMISSION_MODE_OPTIONS.map((option) => [option.value, option]),
) as Record<PermissionMode, (typeof PERMISSION_MODE_OPTIONS)[number]>;

function openDetail(event: MouseEvent<HTMLElement>): void {
  if (targetsResourceAction(event)) return;
  event.currentTarget.querySelector("a")?.click();
}

interface MachineRowProps {
  host: Host;
  detailHref: string;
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
  canRetryUpdate: boolean;
  lifecycleActionPending: boolean;
  retryUpdatePending: boolean;
  machineProvider: SystemMachineProvider | null;
  canManage?: boolean;
}

export function MachineRowContent({
  host,
  detailHref,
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
  canRetryUpdate,
  lifecycleActionPending,
  retryUpdatePending,
  machineProvider,
  canManage = true,
}: MachineRowProps) {
  const permission = PERMISSION_MODE_PRESENTATION[host.maxPermissionMode];
  const projectLabel = `${projectCount} ${projectCount === 1 ? "project" : "projects"}`;
  const connectionLabel = machineStatusLabel({ host, now });
  if (!canManage)
    return (
      <SettingsRow className="justify-between">
        <MachineLabel
          host={host}
          machineProvider={machineProvider}
          nameClassName="text-sm font-medium text-foreground"
        />
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-subtle-foreground">
          <MachineStatusDot tone={machineStatusTone(host)} />
          {connectionLabel}
        </span>
      </SettingsRow>
    );

  return (
    <SettingsRow>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div
          data-machine-row
          className="group group/machine -mx-2 flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-2 transition-colors hover:bg-state-hover focus-within:bg-state-hover"
          onClick={openDetail}
        >
          <UrlLink
            href={detailHref}
            aria-label={`Open ${host.name}`}
            className="flex min-w-0 flex-1 items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex min-w-0 items-center gap-1.5">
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
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-subtle-foreground/75">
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
                <span className="shrink-0">{projectLabel}</span>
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
          </UrlLink>
          <div className="flex shrink-0 items-center gap-1">
            <ResourceOverflowMenu
              label={`${host.name} actions`}
              items={machineActions({
                host,
                machineProvider,
                isPrimary,
                canMoveServerHere,
                serverMoveEnabled,
                canRetryUpdate,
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

function MachinesSettings({ Actions }: SettingsPageProps) {
  const config = useSystemConfig();
  const [openedAt] = useState(Date.now);
  const machines = useMachineList({ includeCreating: true });
  const machineProviders = useMachineProviders();
  const projects = useAllProjects();
  const machinesHref = useService(Navigate).settingsHref({
    section: "machines",
  });
  const renameHost = useUpdateMachine();
  const retryHostUpdate = useRetryMachineUpdate();
  const {
    suspend: suspendHost,
    resume: resumeHost,
    retryCleanup: retryHostCleanup,
  } = useMachineLifecycle();
  const serverMove = useServerMoveStatus()?.move ?? null;
  const [tools, setTools] = useState<MachineTools | null>(null);
  const [showAllMachines, setShowAllMachines] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Host | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Host | null>(null);
  const [moveServerTarget, setMoveServerTarget] = useState<Host | null>(null);

  const managed = useManagedMachineIds(machines.data);
  const hosts = managed.known ? machines.data : undefined;
  const serverPrimaryHostId = config?.primaryHostId ?? null;
  const serverMoveEnabled = config?.experiments.serverMove ?? false;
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

  const now = Math.max(openedAt, machines.dataUpdatedAt);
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
          detailHref={`${machinesHref}/${encodeURIComponent(host.id)}`}
          canManage={managed.ids?.has(host.id) ?? true}
          isPrimary={host.id === serverPrimaryHostId}
          isThisMachine={showThisMachineBadge && host.id === tools?.localHostId}
          showServerBadge={host.id === serverPrimaryHostId}
          platformLabel={platformLabelOf(host, tools, config)}
          projectCount={projectCountByHostId.get(host.id) ?? 0}
          now={now}
          onRename={() => {
            renameHost.reset();
            setRenameTarget(host);
          }}
          onRemove={() => {
            setRemoveTarget(host);
          }}
          onReconnect={() => tools?.reconnect(host.id)}
          canRetryUpdate={tools?.updateOf(host).canRetry ?? false}
          onRetryUpdate={() =>
            retryHostUpdate.mutate(host.id, {
              onSuccess: () => {
                toast.success(`Update retry requested for ${host.name}`);
              },
            })
          }
          retryUpdatePending={
            retryHostUpdate.isPending && retryHostUpdate.variables === host.id
          }
          onSuspend={() =>
            suspendHost.mutate(host.id, {
              onSuccess: () => toast.success(`${host.name} suspended`),
            })
          }
          onResume={() =>
            resumeHost.mutate(host.id, {
              onSuccess: () => toast.success(`${host.name} resumed`),
            })
          }
          onRetryCleanup={() =>
            retryHostCleanup.mutate(host.id, {
              onSuccess: () =>
                toast.success(`Cleanup retried for ${host.name}`),
            })
          }
          canMoveServerHere={
            config !== null &&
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
      <Actions>
        <Button size="sm" variant="outline" onClick={() => tools?.add()}>
          <Icon name="Plus" className="size-3.5" />
          Add a machine
        </Button>
      </Actions>
      <div className="space-y-8">
        <SettingsSection bodyClassName="space-y-3 border-0 bg-transparent p-0">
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
          <SettingsInfoNote
            ariaLabel="About the bb server"
            title="How machines connect"
          >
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
          </SettingsInfoNote>
          <div
            className={cn(
              "rounded-lg border border-border bg-card px-4 py-3.5",
              hasMachineRows && "py-2",
            )}
          >
            {hosts === undefined ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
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
                  {showAllMachines
                    ? "Show fewer machines"
                    : "Show all machines"}
                </span>
              </button>
            ) : null}
          </div>
        </SettingsSection>
        {managed.known && managed.ids === null ? (
          <Outlet of={SettingsView} slot="machineAccess" />
        ) : null}
      </div>

      <Outlet
        of={SettingsView}
        slot="machineTools"
        props={{ onReady: setTools }}
      />

      <MachineRenameDialog
        target={renameTarget}
        pending={renameHost.isPending}
        errorMessage={
          renameHost.isError
            ? errorText(renameHost.error, "Couldn't rename the machine.")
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

export default withQueries(MachinesSettings);
