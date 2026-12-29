import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  PERMISSION_MODE_OPTIONS,
  type Host,
  type PermissionMode,
} from "@bb/domain";
import type { SystemMachineProvider } from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import "@bb/shared-ui/icon-extended";
import { formatRelativeTime } from "@bb/shared-ui/lib/relative-time";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  machineStatusLabel,
  machineStatusTone,
} from "@bb/shared-ui/machine-status";
import { MachineStatusDot } from "@bb/shared-ui/machine-status-dot";
import { Pill } from "@bb/shared-ui/pill";
import { ResourceOverflowMenu } from "@bb/shared-ui/resource-list";
import {
  SettingsBadge,
  SettingsDetailRow,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import { Navigate } from "@get-bb/plugin";
import { Outlet, useService } from "@get-bb/plugin/app";
import { ProviderIcon, showErrorToast, UrlLink } from "@get-bb/plugin/ui";
import {
  SettingsView,
  type MachineTools,
  type SettingsDetailProps,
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
  useProviderCliStatus,
  useRetryMachineUpdate,
  useServerMoveStatus,
  useSetPermissionLimit,
  useUpdateMachine,
} from "../shared/machines";
import { useProviders } from "../shared/providers";
import { withQueries } from "../shared/queries";
import { canMoveServerHere } from "../shared/server-move";
import {
  MachineLifecycleActions,
  MachineLifecycleNotice,
  type MachineLifecycleNoticeState,
} from "./machine-lifecycle";
import {
  machineRemovalConsequences,
  MachineRemoveDialog,
  serverMachineRemoveDisabledReason,
} from "./machine-remove-dialog";
import { MachineRenameDialog } from "./machine-rename-dialog";
import { MachineTypeSettings } from "./machine-type";
import { MoveServerDialog } from "./move-server-dialog";
import { hasOldServerCopy, OldServerCopySection } from "./old-server-copy";

const PERMISSION_LIMIT_DESCRIPTION =
  "Highest permission mode any thread on the selected machine may run with. Threads that ask for more resolve down to it, and a provider that supports nothing this low can't run here.";

function headerMeta({
  host,
  platformLabel,
  now,
}: {
  host: Host;
  platformLabel: string | null;
  now: number;
}): string {
  const parts: string[] = [machineStatusLabel({ host, now })];
  if (platformLabel !== null) parts.push(platformLabel);
  parts.push(
    `paired ${formatRelativeTime({ timestamp: host.createdAt, now })}`,
  );
  return parts.join(" · ");
}

interface PermissionLimitCardProps {
  disabled: boolean;
  onSelect: (permissionMode: PermissionMode) => void;
  value: PermissionMode;
}

function PermissionLimitCards({
  disabled,
  onSelect,
  value,
}: PermissionLimitCardProps) {
  return (
    <div role="radiogroup" aria-label="Permission limit">
      <SettingsRowList>
        {PERMISSION_MODE_OPTIONS.map((option) => {
          const selected = option.value === value;
          return (
            <SettingsRow key={option.value} className="items-start">
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={disabled}
                onClick={() => {
                  if (!selected) onSelect(option.value);
                }}
                className={cn(
                  "flex w-full items-start gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  disabled && "opacity-70",
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-foreground" : "border-input",
                  )}
                >
                  {selected ? (
                    <span className="size-2 rounded-full bg-foreground" />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-foreground">
                    {option.label}
                  </span>
                  {option.description ? (
                    <span className="mt-0.5 block text-xs leading-snug text-subtle-foreground/75">
                      {option.description}
                    </span>
                  ) : null}
                </span>
              </button>
            </SettingsRow>
          );
        })}
      </SettingsRowList>
    </div>
  );
}

export function MachineSettingsHeader({
  Actions,
  host,
  machineProvider,
  platformLabel,
  now,
  isPrimary,
  isThisMachine,
  showServerBadge,
  lifecycleNotice,
  lifecycleActionPending,
  onSuspend,
  onResume,
  onRetryCleanup,
  onRename,
  onReconnect,
  canMoveServerHere,
  onMoveServerHere,
}: SettingsPageProps & {
  host: Host;
  machineProvider: SystemMachineProvider | null;
  platformLabel: string | null;
  now: number;
  isPrimary: boolean;
  isThisMachine: boolean;
  showServerBadge: boolean;
  lifecycleNotice: MachineLifecycleNoticeState | null;
  lifecycleActionPending: boolean;
  onSuspend: () => void;
  onResume: () => void;
  onRetryCleanup: () => void;
  onRename: () => void;
  onReconnect: () => void;
  canMoveServerHere: boolean;
  onMoveServerHere: () => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex min-w-0 items-center gap-2">
        <MachineStatusDot tone={machineStatusTone(host)} />
        <p className="min-w-0 text-sm leading-5 text-muted-foreground">
          {headerMeta({ host, platformLabel, now })}
        </p>
        {isThisMachine ? <SettingsBadge>This machine</SettingsBadge> : null}
        {showServerBadge ? <SettingsBadge>Server</SettingsBadge> : null}
      </div>
      <MachineLifecycleNotice notice={lifecycleNotice} />
      <Actions>
        <MachineLifecycleActions
          host={host}
          machineProvider={machineProvider}
          pending={lifecycleActionPending}
          onSuspend={onSuspend}
          onResume={onResume}
          onRetryCleanup={onRetryCleanup}
        />
        <ResourceOverflowMenu
          label={`${host.name} actions`}
          items={machineActions({
            host,
            machineProvider,
            isPrimary,
            canMoveServerHere,
            lifecycleActionPending,
            onRename,
            onReconnect,
            onMoveServerHere,
          })}
        />
      </Actions>
    </div>
  );
}

function MachineSettings({ Actions, id: hostId }: SettingsDetailProps) {
  const navigate = useService(Navigate);
  const [openedAt] = useState(Date.now);
  const machines = useMachineList();
  const machineProviders = useMachineProviders();
  const config = useSystemConfig();
  const allProjects = useAllProjects();
  const [tools, setTools] = useState<MachineTools | null>(null);
  const renameHost = useUpdateMachine();
  const retryHostUpdate = useRetryMachineUpdate();
  const {
    suspend: suspendHost,
    resume: resumeHost,
    retryCleanup: retryHostCleanup,
  } = useMachineLifecycle();
  const updatePermissionCeiling = useSetPermissionLimit(tools);
  const serverMoveStatus = useServerMoveStatus();
  const [renameOpen, setRenameOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [moveServerOpen, setMoveServerOpen] = useState(false);

  const hosts = machines.data;
  const host = hosts?.find((candidate) => candidate.id === hostId) ?? null;
  const lifecycleMessage = host?.lifecycle.message ?? null;
  const lifecycleNotice =
    host === null
      ? null
      : { phase: host.lifecycle.phase, message: lifecycleMessage };
  const primaryHostId = config?.primaryHostId ?? null;
  const serverMoveEnabled = config?.experiments.serverMove ?? false;
  const isPrimary = host !== null && host.id === primaryHostId;
  const showThisMachineBadge =
    (hosts?.filter((candidate) => candidate.type === "persistent").length ??
      0) > 1;
  const isThisMachine =
    showThisMachineBadge && host !== null && host.id === tools?.localHostId;
  const machineProvider =
    host?.machineProviderId === null || host?.machineProviderId === undefined
      ? null
      : (machineProviders?.find(
          (provider) => provider.id === host.machineProviderId,
        ) ?? null);

  const projects = useMemo(
    () =>
      (allProjects ?? []).filter((project) =>
        project.sources.some((source) => source.hostId === hostId),
      ),
    [allProjects, hostId],
  );

  const providerCli = useProviderCliStatus(host);
  const providerRoster = useProviders().data;
  const installedProviders = Object.entries(providerCli.status ?? {}).flatMap(
    ([providerId, entry]) =>
      entry.installed
        ? [
            {
              ...entry,
              providerId,
              provider: providerRoster?.find(({ id }) => id === providerId),
            },
          ]
        : [],
  );
  const updateIssueCount = installedProviders.filter(
    ({ versionUnsupported, needsUpdate }) => versionUnsupported || needsUpdate,
  ).length;

  const now = Math.max(openedAt, machines.dataUpdatedAt);
  const platformLabel =
    host === null ? null : platformLabelOf(host, tools, config);

  if (hosts === undefined) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  if (host === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Machine is no longer paired.
      </p>
    );
  }

  const updateStatus = tools?.updateOf(host);
  const lastServerMove = serverMoveStatus?.lastMove ?? null;

  return (
    <>
      <div className="space-y-6 pb-10">
        <MachineSettingsHeader
          Actions={Actions}
          host={host}
          machineProvider={machineProvider}
          platformLabel={platformLabel}
          now={now}
          isPrimary={isPrimary}
          isThisMachine={isThisMachine}
          showServerBadge={isPrimary}
          lifecycleNotice={lifecycleNotice}
          lifecycleActionPending={
            suspendHost.isPending ||
            resumeHost.isPending ||
            retryHostCleanup.isPending
          }
          onSuspend={() => suspendHost.mutate(host.id)}
          onResume={() => resumeHost.mutate(host.id)}
          onRetryCleanup={() => retryHostCleanup.mutate(host.id)}
          onRename={() => {
            renameHost.reset();
            setRenameOpen(true);
          }}
          canMoveServerHere={
            config !== null &&
            canMoveServerHere({
              host,
              primaryHostId,
              move: serverMoveStatus?.move ?? null,
              serverMoveEnabled,
            })
          }
          onReconnect={() => tools?.reconnect(host.id)}
          onMoveServerHere={() => setMoveServerOpen(true)}
        />

        {host.type === "persistent" ? (
          <MachineTypeSettings host={host} />
        ) : null}

        <SettingsSection
          title="Permission limit"
          description={PERMISSION_LIMIT_DESCRIPTION}
        >
          <PermissionLimitCards
            value={host.maxPermissionMode}
            disabled={updatePermissionCeiling.isPending}
            onSelect={(maxPermissionMode) =>
              tools !== null &&
              updatePermissionCeiling.mutate(
                { hostId: host.id, maxPermissionMode },
                {
                  onError: (error) => {
                    showErrorToast({
                      error,
                      fallbackMessage: `Couldn't change the permission limit for ${host.name}.`,
                    });
                  },
                },
              )
            }
          />
        </SettingsSection>

        <SettingsSection title="Provider CLIs">
          <SettingsRowList>
            <SettingsDetailRow label="Installed">
              {host.status !== "connected" ? (
                <span>Unavailable while offline</span>
              ) : providerCli.checking ? (
                <span>Checking…</span>
              ) : providerCli.failed ? (
                <span>Status unavailable</span>
              ) : (
                <>
                  {installedProviders.length > 0 ? (
                    <span className="flex min-w-0 flex-wrap items-center justify-start gap-x-3 gap-y-1 @min-[36rem]/settings:justify-end">
                      {installedProviders.map((entry) => (
                        <span
                          key={entry.providerId}
                          className="inline-flex min-w-0 items-center gap-1.5"
                        >
                          <span
                            data-provider-icon={entry.providerId}
                            aria-hidden
                            className="flex size-3.5 shrink-0 items-center justify-center"
                          >
                            <ProviderIcon
                              providerKind="agent"
                              provider={
                                entry.provider ?? { id: entry.providerId }
                              }
                              className="size-3.5"
                            />
                          </span>
                          <span>{entry.displayName}</span>
                          {entry.currentVersion ? (
                            <span>{entry.currentVersion}</span>
                          ) : null}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span>None installed</span>
                  )}
                  {updateIssueCount > 0 ? (
                    <UrlLink
                      href={navigate.settingsHref({ section: "updates" })}
                      className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                      <Pill
                        variant="outline"
                        size="sm"
                        className="border-attention/50 bg-surface-attention text-warning-text transition-colors hover:border-attention hover:text-foreground"
                      >
                        {updateIssueCount} to fix
                      </Pill>
                    </UrlLink>
                  ) : null}
                </>
              )}
            </SettingsDetailRow>
          </SettingsRowList>
        </SettingsSection>

        <SettingsSection title="Machine information">
          <SettingsRowList>
            <SettingsDetailRow label="Projects">
              {projects.length === 0 ? (
                <span>None</span>
              ) : (
                <span className="min-w-0 truncate">
                  {projects.map((project, index) => (
                    <span key={project.id}>
                      {index > 0 ? " · " : ""}
                      <UrlLink
                        href={`${navigate.settingsHref({ section: "projects" })}/${encodeURIComponent(project.id)}`}
                        className="hover:text-foreground"
                      >
                        {project.name}
                      </UrlLink>
                    </span>
                  ))}
                </span>
              )}
            </SettingsDetailRow>
            <SettingsDetailRow label="Updates">
              <span>{updateStatus?.status ?? "Up to date"}</span>
              {updateStatus?.canRetry ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={retryHostUpdate.isPending}
                  onClick={() =>
                    retryHostUpdate.mutate(host.id, {
                      onSuccess: () => {
                        toast.success(
                          `Update retry requested for ${host.name}`,
                        );
                      },
                    })
                  }
                >
                  {retryHostUpdate.isPending ? "Retrying…" : "Retry update"}
                </Button>
              ) : null}
            </SettingsDetailRow>
          </SettingsRowList>
        </SettingsSection>

        {serverMoveEnabled && hasOldServerCopy(host, lastServerMove) ? (
          <OldServerCopySection host={host} lastMove={lastServerMove} />
        ) : null}

        <SettingsSection
          title="Danger zone"
          description={
            isPrimary
              ? serverMachineRemoveDisabledReason(serverMoveEnabled)
              : `Revokes ${host.name}'s access to this server. ${machineRemovalConsequences(host)}`
          }
        >
          <SettingsRowList>
            <SettingsRow>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={isPrimary}
                onClick={() => setRemoveOpen(true)}
              >
                Remove machine
              </Button>
            </SettingsRow>
          </SettingsRowList>
        </SettingsSection>
      </div>

      <MachineRenameDialog
        target={renameOpen ? host : null}
        pending={renameHost.isPending}
        errorMessage={
          renameHost.isError
            ? errorText(renameHost.error, "Couldn't rename the machine.")
            : null
        }
        onOpenChange={(open) => {
          if (!open && !renameHost.isPending) setRenameOpen(false);
        }}
        onRename={(target, name) =>
          renameHost.mutate(
            { hostId: target.id, name },
            { onSuccess: () => setRenameOpen(false) },
          )
        }
      />

      <MachineRemoveDialog
        target={removeOpen ? host : null}
        onOpenChange={setRemoveOpen}
        onRemoved={() => navigate.toSettings({ section: "machines" })}
      />

      <MoveServerDialog
        target={moveServerOpen ? host : null}
        onOpenChange={setMoveServerOpen}
      />

      <Outlet
        of={SettingsView}
        slot="machineTools"
        props={{ onReady: setTools }}
      />
    </>
  );
}

export default withQueries(MachineSettings);
