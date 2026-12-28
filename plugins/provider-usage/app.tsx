import { Shell, type Client } from "@get-bb/plugin";
import { definePlugin, useService } from "@get-bb/plugin/app";
import {
  type SidebarFooterDisclosureProps,
  lazy,
  ProviderIcon,
  useSidebarThreads,
  usePluginId,
} from "@get-bb/plugin/experimental-ui";
import { useBbContext } from "@get-bb/plugin/ui";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { z } from "zod";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isNonImeKey } from "@/lib/ime-keyboard";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { UsageReports } from "./contract.js";
import {
  formatUsageReset,
  formatUsdCents,
  usageBarColorClass,
} from "./usage-format.js";
import { LIST_HOVER_TRANSITION } from "@/components/ui/motion";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
} from "@/components/ui/option-display";
import {
  providerUsageTone,
  selectUnpooledMachine,
  selectUsageMachine,
  type UsageMachine,
  type UsageProvider,
  type UsageSnapshot,
  type UsageWindow as UsageWindowValue,
} from "./usage-schema.js";
import {
  currentUsageWindows,
  emptyUsageMessage,
  emptyWindowsMessage,
  hasReportedUsage,
  offlineUsageMessage,
  refreshErrorNotice,
  usageFeedbackMessages,
} from "./usage-feedback.js";

const UsageSettings = lazy(() =>
  import("./settings.js").then((module) => ({
    default: module.UsageSettings,
  })),
);

export interface UsageStoreSnapshot {
  data: UsageSnapshot | null;
  error: string | null;
  isRefreshing: boolean;
}

type GetUsage = Client<typeof UsageReports, "app">["getUsage"];

const ALL_PROVIDERS_TAB_ID = "all";
const NO_MACHINES: UsageMachine[] = [];
const refreshTargetsSchema = z.array(
  z.object({
    machineIds: z.array(z.string()),
    providerIds: z.array(z.string()),
  }),
);
const CARD_MAX_AGE_MS = 2 * 60_000;
const FOCUS_MAX_AGE_MS = 5 * 60_000;
const SAFETY_REFRESH_INTERVAL_MS = 30 * 60_000;
const storeListeners = new Set<() => void>();
let storeSnapshot: UsageStoreSnapshot = {
  data: null,
  error: null,
  isRefreshing: false,
};
let activeRefreshCount = 0;
let queuedRefresh: Promise<void> = Promise.resolve();
let lastMachineId: string | null = null;
let lastProviderIdByMachine = new Map<string, string>();

function readSelectedMachine(storageKey: string | null): string | null {
  if (lastMachineId !== null) return lastMachineId;
  if (storageKey !== null) {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored !== null && stored.length > 0) return stored;
    } catch {}
  }
  return lastMachineId;
}

function updateStore(next: UsageStoreSnapshot): void {
  storeSnapshot = next;
  for (const listener of storeListeners) listener();
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => storeListeners.delete(listener);
}

function getStoreSnapshot(): UsageStoreSnapshot {
  return storeSnapshot;
}

function refreshUsage({
  getUsage,
  force,
  machineIds,
  maxAgeMs,
  providerIds,
  signal,
}: {
  getUsage: GetUsage;
  force: boolean;
  machineIds: string[] | null;
  maxAgeMs: number;
  providerIds: string[];
  signal?: AbortSignal;
}): Promise<void> {
  activeRefreshCount += 1;
  updateStore({ ...storeSnapshot, error: null, isRefreshing: true });
  queuedRefresh = queuedRefresh.then(async () => {
    try {
      const data = await getUsage(
        { force, machineIds, maxAgeMs, providerIds },
        {
          signal:
            signal === undefined
              ? AbortSignal.timeout(60_000)
              : AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
        },
      );
      updateStore({
        data,
        error: null,
        isRefreshing: activeRefreshCount > 1,
      });
    } catch (cause) {
      if (signal?.aborted === true) {
        return;
      }
      console.warn("Provider usage refresh failed", cause);
      updateStore({
        ...storeSnapshot,
        error: "Couldn’t refresh usage.",
      });
    } finally {
      activeRefreshCount -= 1;
      if (activeRefreshCount === 0 && storeSnapshot.isRefreshing) {
        updateStore({ ...storeSnapshot, isRefreshing: false });
      }
    }
  });
  return queuedRefresh;
}

function formatResetCountdown(resetsAt: string | null): string | null {
  if (resetsAt === null) return null;
  const remaining = new Date(resetsAt).getTime() - Date.now();
  if (!Number.isFinite(remaining)) return null;
  if (remaining <= 0) return "now";
  const minutes = Math.ceil(remaining / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}
function shortWindowLabel(label: string): string {
  return label
    .replace(/^Five-hour limit(?= · |$)|^5 hours$/u, "5h")
    .replace(/^Weekly limit$|^Weekly/u, "7d")
    .replace(/^Daily limit(?= · |$)/u, "1d");
}

function usageToneTextClass(usedPercent: number): string {
  if (usedPercent >= 95) return "text-destructive";
  if (usedPercent >= 80) return "text-warning";
  return "text-sidebar-foreground";
}

type MessageNotice = {
  kind: "stale" | "empty";
  icon: "CloudOff" | "AlertTriangle" | "AlertCircle" | "Info";
  message: string;
  retry: boolean;
};

type CardNotice = { kind: "loading" } | MessageNotice;

function UsageSkeleton({ rows }: { rows: number }) {
  return (
    <div role="status" aria-label={usageFeedbackMessages.loading}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-6 items-center gap-2">
          <Skeleton className="size-3.5 rounded-full" />
          <Skeleton
            className={cn("h-2", index % 2 === 0 ? "w-2/5" : "w-1/3")}
          />
          <span className="flex-1" />
          <Skeleton className="h-2 w-9" />
          <Skeleton className="h-2 w-9" />
        </div>
      ))}
    </div>
  );
}

function UsageNotice({
  notice,
  onRetry,
  className,
}: {
  notice: MessageNotice;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-start gap-1.5 text-2xs text-subtle-foreground",
        className,
      )}
    >
      <Icon
        name={notice.icon}
        aria-hidden="true"
        className={cn(
          "mt-px size-3 shrink-0",
          notice.icon === "AlertTriangle" && "text-warning",
        )}
      />
      <span className="min-w-0 flex-1">{notice.message}</span>
      {notice.retry ? (
        <button
          type="button"
          className="shrink-0 rounded-sm text-sidebar-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          onClick={onRetry}
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

const USAGE_GRID_CLASS_NAME =
  "grid grid-cols-[max-content_minmax(0,1fr)_max-content_max-content] gap-x-3";

function UsageWindow({ window }: { window: UsageWindowValue }) {
  const [showReset, setShowReset] = useState(false);
  const reset = formatUsageReset(window.resetsAt);
  const countdown = formatResetCountdown(window.resetsAt);
  const value =
    window.cost === null
      ? Math.round(window.usedPercent) + "% used"
      : formatUsdCents(window.cost.usedUsdCents, true) +
        " / " +
        formatUsdCents(window.cost.limitUsdCents, false);
  return (
    <button
      type="button"
      className="col-span-full grid grid-cols-subgrid rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      title={`${window.label} · ${reset ?? "Reset time not reported"}`}
      aria-label={`${window.label}: ${value}. ${reset ?? "Reset time not reported"}`}
      aria-expanded={showReset}
      onClick={() => setShowReset((shown) => !shown)}
    >
      <span className="col-span-full grid h-5 grid-cols-subgrid items-center text-2xs">
        <span className="max-w-20 truncate text-subtle-foreground">
          {shortWindowLabel(window.label)}
        </span>
        <span className="h-1 min-w-0 overflow-hidden rounded-full bg-sidebar-border">
          <span
            className={
              "block h-full rounded-full " +
              usageBarColorClass(window.usedPercent)
            }
            style={{
              width: Math.max(2, Math.min(100, window.usedPercent)) + "%",
            }}
          />
        </span>
        <span
          className={cn(
            "text-right tabular-nums",
            usageToneTextClass(window.usedPercent),
          )}
        >
          {Math.round(window.usedPercent)}%
        </span>
        <span
          aria-hidden="true"
          className="min-w-9 text-right tabular-nums text-subtle-foreground"
        >
          {countdown ?? "—"}
        </span>
      </span>
      {showReset ? (
        <span className="col-span-full pb-1 text-2xs text-subtle-foreground">
          {reset ?? "Reset time not reported."}
          {window.cost === null ? "" : ` · ${value}`}
        </span>
      ) : null}
    </button>
  );
}

function accountStatusMessage(
  account: UsageProvider,
  windows: readonly UsageWindowValue[],
): string | null {
  const usage = account.usage;
  switch (usage?.status) {
    case undefined:
      return "Usage not reported.";
    case "ok":
      return windows.length === 0 ? emptyWindowsMessage(usage.windows) : null;
    case "not_installed":
      return "Not installed on this machine.";
    case "unauthenticated":
      return account.signInHint;
    case "expired":
      return account.expiredHint;
    case "error":
      return usage.message;
  }
}

type RenameAccount = (id: string, name: string) => Promise<unknown>;

function AccountNameEditor({
  account,
  name,
  onRename,
  onClose,
}: {
  account: UsageProvider;
  name: string;
  onRename: RenameAccount;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const next = draft.trim();
    if (next === "" || saving) return;
    if (next === name) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onRename(account.id, next);
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Couldn’t save the name.",
      );
      setSaving(false);
    }
  };
  return (
    <div className="col-span-full space-y-1 pb-1">
      <div className="flex min-w-0 items-center gap-1">
        <Input
          autoFocus
          maxLength={80}
          aria-label={`Name for ${name}`}
          className="h-6 min-w-0 flex-1 px-1.5 text-2xs"
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          onKeyDown={(event) => {
            if (isNonImeKey(event, "Enter")) void save();
            if (isNonImeKey(event, "Escape")) {
              event.stopPropagation();
              onClose();
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          className="h-6 px-2 text-2xs"
          disabled={saving || draft.trim() === ""}
          onClick={() => void save()}
        >
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 px-1.5 text-2xs"
          disabled={saving}
          onClick={onClose}
        >
          Cancel
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-2xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function AccountUsage({
  account,
  loading,
  unavailable,
  onRename,
}: {
  account: UsageProvider;
  loading: boolean;
  unavailable: boolean;
  onRename: RenameAccount | null;
}) {
  const [renaming, setRenaming] = useState(false);
  const usage = account.usage;
  const email = usage?.status === "ok" ? usage.accountEmail : null;
  const title = account.accountLabel ?? email ?? account.displayName;
  const plan = usage?.status === "ok" ? usage.planLabel : null;
  const windows =
    usage?.status === "ok" ? currentUsageWindows(usage.windows) : [];
  const message =
    usage === null && loading
      ? usageFeedbackMessages.loading
      : usage === null && unavailable
        ? usageFeedbackMessages.unavailable
        : accountStatusMessage(account, windows);
  return (
    <section
      aria-label={
        title.toLowerCase().startsWith(account.displayName.toLowerCase())
          ? title
          : `${account.displayName} ${title}`
      }
      className="col-span-full grid grid-cols-subgrid"
    >
      <div className="col-span-full flex h-5 min-w-0 items-center gap-1.5">
        <ProviderIcon
          providerKind="agent"
          provider={{ ...account, id: account.providerId }}
          fallback="Bot"
          className="size-3 shrink-0"
        />
        <h3
          title={title}
          className="min-w-0 truncate text-2xs font-medium text-sidebar-foreground"
        >
          {title}
        </h3>
        {onRename === null ? null : (
          <button
            type="button"
            title="Rename"
            aria-label={`Rename ${title}`}
            aria-expanded={renaming}
            className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            onClick={() => setRenaming((open) => !open)}
          >
            <Icon name="Edit" aria-hidden="true" className="size-3" />
          </button>
        )}
        <span className="flex-1" />
        {plan === null ? null : (
          <span className="shrink-0 rounded-sm bg-sidebar-border/60 px-1 py-0.5 text-2xs leading-none text-subtle-foreground">
            {plan}
          </span>
        )}
      </div>
      {renaming && onRename !== null ? (
        <AccountNameEditor
          account={account}
          name={title}
          onRename={onRename}
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {email !== null && email !== title ? (
        <p
          title={email}
          className="col-span-full truncate text-2xs text-subtle-foreground"
        >
          {email}
        </p>
      ) : null}
      {account.refreshError ? (
        <p className="col-span-full text-2xs text-subtle-foreground">
          {refreshErrorNotice(account.refreshError, windows.length > 0)}
        </p>
      ) : null}
      {message !== null ? (
        <p className="col-span-full text-2xs text-subtle-foreground">
          {message}
        </p>
      ) : (
        windows.map((window) => (
          <UsageWindow key={window.label} window={window} />
        ))
      )}
    </section>
  );
}

function ProviderAccounts({
  accounts,
  loading,
  unavailable,
  onRename,
}: {
  accounts: UsageProvider[];
  loading: boolean;
  unavailable: boolean;
  onRename: RenameAccount | null;
}) {
  return accounts.map((account) => (
    <AccountUsage
      key={account.id}
      account={account}
      loading={loading}
      unavailable={unavailable}
      onRename={onRename}
    />
  ));
}

function MachineSelector({
  machines,
  activeMachine,
  onSelect,
}: {
  machines: UsageMachine[];
  activeMachine: UsageMachine | null;
  onSelect: (machineId: string) => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={machines.length === 0}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={
            activeMachine === null
              ? "Usage machine"
              : "Usage machine: " + activeMachine.displayName
          }
          disabled={machines.length === 0}
          className={cn(
            OPTION_BASE_CLASS_NAME,
            OPTION_INTERACTIVE_CLASS_NAME,
            LIST_HOVER_TRANSITION,
            "h-6 shrink overflow-hidden px-1.5 text-2xs text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
          )}
        >
          <span className="block min-w-0 flex-1 truncate">
            {activeMachine?.displayName ?? "Usage"}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        mobileTitle="Usage source"
        className="max-w-72"
      >
        {machines.map((machine) => {
          const isActive = machine.id === activeMachine?.id;
          return (
            <DropdownMenuItem
              key={machine.id}
              role="menuitemradio"
              aria-label={machine.displayName}
              aria-checked={isActive}
              onSelect={() => onSelect(machine.id)}
              className="flex items-center gap-2"
            >
              <Icon
                name={machine.id.startsWith("source:") ? "Layers" : "Laptop"}
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate">
                {machine.displayName}
              </span>
              <Icon
                name="Check"
                aria-hidden="true"
                className={cn(
                  "size-3.5 shrink-0",
                  isActive ? "opacity-100" : "opacity-0",
                )}
              />
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ProviderUsageStatusContent({
  getUsage,
  dismiss,
  snapshot,
  threadMachineId,
  refreshEnabled = true,
  machineSelectionStorageKey = null,
  onRename = null,
}: SidebarFooterDisclosureProps & {
  getUsage: GetUsage;
  snapshot: UsageStoreSnapshot;
  threadMachineId: string | null;
  refreshEnabled?: boolean;
  machineSelectionStorageKey?: string | null;
  onRename?: RenameAccount | null;
}) {
  const [, refreshCountdowns] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(
      () => refreshCountdowns((tick) => tick + 1),
      60_000,
    );
    return () => window.clearInterval(timer);
  }, []);
  const machines = snapshot.data?.machines ?? NO_MACHINES;
  const [requestedMachineId, setRequestedMachineId] = useState<string | null>(
    () => readSelectedMachine(machineSelectionStorageKey),
  );
  const [requestedProviderIds, setRequestedProviderIds] = useState(
    lastProviderIdByMachine,
  );
  const activeMachine = selectUsageMachine(
    machines,
    requestedMachineId,
    threadMachineId,
  );
  const localMachine = useMemo(
    () => selectUnpooledMachine(machines, activeMachine, threadMachineId),
    [machines, activeMachine, threadMachineId],
  );
  const providers = useMemo(() => {
    const groups = new Map<
      string,
      UsageProvider & { accounts: UsageProvider[] }
    >();
    for (const account of [
      ...(activeMachine?.providers ?? []),
      ...(localMachine?.providers ?? []),
    ]) {
      if (account.usage?.status === "not_installed") continue;
      const group = groups.get(account.providerId);
      if (group) group.accounts.push(account);
      else
        groups.set(account.providerId, {
          ...account,
          id: account.providerId,
          accounts: [account],
        });
    }
    return [...groups.values()];
  }, [activeMachine, localMachine]);
  const requestedProviderId =
    activeMachine === null
      ? null
      : (requestedProviderIds.get(activeMachine.id) ?? null);
  const showAllTab = providers.length > 1;
  const tabIds = useMemo(
    () => [
      ...(showAllTab ? [ALL_PROVIDERS_TAB_ID] : []),
      ...providers.map((provider) => provider.id),
    ],
    [providers, showAllTab],
  );
  const activeTabId = tabIds.includes(requestedProviderId ?? "")
    ? requestedProviderId
    : (tabIds[0] ?? null);
  const isAllTab = activeTabId === ALL_PROVIDERS_TAB_ID;
  const activeProvider = isAllTab
    ? null
    : (providers.find((provider) => provider.id === activeTabId) ?? null);
  const activeAccounts = isAllTab
    ? providers.flatMap((provider) => provider.accounts)
    : (activeProvider?.accounts ?? []);
  const hasActiveUsage = hasReportedUsage(activeAccounts);
  const hasUsageWindows = activeAccounts.some(
    (account) =>
      account.usage?.status === "ok" && account.usage.windows.length > 0,
  );
  const unavailable = activeMachine?.error != null || snapshot.error !== null;
  const notice: CardNotice | null =
    activeMachine === null
      ? snapshot.error !== null
        ? {
            kind: "empty",
            icon: "AlertCircle",
            message: usageFeedbackMessages.loadFailed,
            retry: true,
          }
        : snapshot.isRefreshing
          ? { kind: "loading" }
          : {
              kind: "empty",
              icon: "Info",
              message: usageFeedbackMessages.noSources,
              retry: false,
            }
      : activeMachine.status === "disconnected"
        ? {
            kind: hasActiveUsage ? "stale" : "empty",
            icon: "CloudOff",
            message: offlineUsageMessage(activeMachine, hasActiveUsage),
            retry: false,
          }
        : snapshot.error !== null || activeMachine.error !== null
          ? hasActiveUsage
            ? {
                kind: "stale",
                icon: "AlertTriangle",
                message: usageFeedbackMessages.refreshFailed,
                retry: true,
              }
            : {
                kind: "empty",
                icon: "AlertCircle",
                message: usageFeedbackMessages.loadFailed,
                retry: true,
              }
          : activeAccounts.length === 0
            ? {
                kind: "empty",
                icon: "Info",
                message: emptyUsageMessage(activeMachine),
                retry: false,
              }
            : null;
  const panelId = useId();
  const activeProviderId = activeProvider?.id ?? null;
  const refreshProviderIds = isAllTab
    ? providers.map((provider) => provider.id)
    : activeProviderId === null
      ? []
      : [activeProviderId];
  const refreshTargets = [activeMachine, localMachine].flatMap((machine) => {
    if (machine === null) return [];
    const providerIds = refreshProviderIds.filter((id) =>
      machine.providers.some((provider) => provider.providerId === id),
    );
    return providerIds.length === 0
      ? []
      : [{ machineIds: [machine.id], providerIds }];
  });
  const refreshKey = JSON.stringify(refreshTargets);

  useEffect(() => {
    if (!refreshEnabled) return;
    const targets = refreshTargetsSchema.parse(JSON.parse(refreshKey));
    if (targets.length === 0) return;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      for (const target of targets)
        void refreshUsage({
          getUsage,
          force: false,
          ...target,
          maxAgeMs: CARD_MAX_AGE_MS,
        });
    };
    refresh();
    const timer = window.setInterval(refresh, CARD_MAX_AGE_MS);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [getUsage, refreshKey, refreshEnabled]);

  const selectMachine = useCallback(
    (machineId: string) => {
      lastMachineId = machineId;
      setRequestedMachineId(machineId);
      if (machineSelectionStorageKey !== null) {
        try {
          window.localStorage.setItem(machineSelectionStorageKey, machineId);
        } catch {}
      }
    },
    [machineSelectionStorageKey],
  );

  const selectProvider = useCallback(
    (providerId: string) => {
      if (activeMachine === null) return;
      setRequestedProviderIds((current) => {
        const next = new Map(current);
        next.set(activeMachine.id, providerId);
        lastProviderIdByMachine = next;
        return next;
      });
    },
    [activeMachine],
  );

  const reload = () => {
    const targets =
      refreshTargets.length > 0
        ? refreshTargets
        : [
            {
              machineIds: activeMachine === null ? null : [activeMachine.id],
              providerIds: refreshProviderIds,
            },
          ];
    for (const target of targets)
      void refreshUsage({ getUsage, force: true, ...target, maxAgeMs: 0 });
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    let nextIndex: number;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabIds.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabIds.length) % tabIds.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabIds.length - 1;
    } else {
      return;
    }
    const nextTabId = tabIds[nextIndex];
    if (nextTabId === undefined) return;
    event.preventDefault();
    selectProvider(nextTabId);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      .item(nextIndex)
      .focus();
  };

  return (
    <div className="flex min-h-0 flex-col">
      <div
        data-provider-usage-header=""
        className="flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-sidebar-border px-1.5"
      >
        {providers.length < 2 ? (
          <span className="px-1.5 text-2xs font-medium text-sidebar-foreground">
            Usage
          </span>
        ) : (
          <div
            role="tablist"
            aria-label="Usage provider"
            className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto"
          >
            {showAllTab ? (
              <button
                type="button"
                role="tab"
                title="All accounts"
                aria-label="All accounts"
                aria-selected={isAllTab}
                aria-controls={panelId}
                tabIndex={isAllTab ? 0 : -1}
                className={cn(
                  "relative flex h-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring px-2",
                  isAllTab
                    ? "bg-sidebar-accent text-sidebar-foreground"
                    : "text-muted-foreground hover:text-sidebar-foreground",
                )}
                onClick={() => selectProvider(ALL_PROVIDERS_TAB_ID)}
                onKeyDown={(event) => handleTabKeyDown(event, 0)}
              >
                <span aria-hidden="true" className="text-2xs font-medium">
                  All
                </span>
              </button>
            ) : null}
            {providers.map((provider, providerIndex) => {
              const index = providerIndex + (showAllTab ? 1 : 0);
              const isActive = provider.id === activeProvider?.id;
              const tones = provider.accounts.map(providerUsageTone);
              const tone = tones.includes("critical")
                ? "critical"
                : tones.includes("warning")
                  ? "warning"
                  : null;
              return (
                <button
                  key={provider.id}
                  type="button"
                  role="tab"
                  title={
                    tone === null
                      ? provider.displayName
                      : `${provider.displayName}: an account usage window is at least ${tone === "critical" ? "95" : "80"}% used.`
                  }
                  aria-label={provider.displayName}
                  aria-selected={isActive}
                  aria-controls={panelId}
                  tabIndex={isActive ? 0 : -1}
                  className={cn(
                    "relative flex h-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring w-7",
                    isActive
                      ? "bg-sidebar-accent text-sidebar-foreground"
                      : "group/tab text-muted-foreground hover:text-sidebar-foreground",
                  )}
                  onClick={() => selectProvider(provider.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                >
                  <ProviderIcon
                    providerKind="agent"
                    provider={
                      isActive
                        ? provider
                        : { ...provider, strings: { iconTint: null } }
                    }
                    fallback="Bot"
                    className={cn(
                      "size-3.5",
                      !isActive && "opacity-60 group-hover/tab:opacity-100",
                    )}
                  />
                  {tone === null || isActive || isAllTab ? null : (
                    <span
                      aria-hidden="true"
                      data-provider-usage-tone={tone}
                      className={cn(
                        "absolute right-0.5 top-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                        tone === "critical" ? "bg-destructive" : "bg-warning",
                      )}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
        <div className="flex min-w-0 flex-1 justify-end">
          {machines.length === 0 ? null : (
            <MachineSelector
              machines={machines}
              activeMachine={activeMachine}
              onSelect={selectMachine}
            />
          )}
        </div>
        <button
          type="button"
          aria-label="Reload provider usage"
          disabled={snapshot.isRefreshing}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50"
          onClick={reload}
        >
          <ActivityMotion
            motion="spin"
            active={snapshot.isRefreshing}
            icon="RotateCcw"
            aria-hidden
            iconClassName="size-3.5"
          />
        </button>
        <button
          type="button"
          aria-label="Collapse provider usage"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          onClick={dismiss}
        >
          <Icon name="ChevronDown" aria-hidden="true" className="size-4" />
        </button>
      </div>
      <div
        id={panelId}
        role="tabpanel"
        aria-label={
          activeMachine === null
            ? "Provider usage"
            : isAllTab
              ? activeMachine.displayName + " usage for all accounts"
              : activeProvider === null
                ? "Provider usage"
                : activeMachine.displayName +
                  " " +
                  activeProvider.displayName +
                  " usage"
        }
        className="min-h-0 overflow-y-auto p-2.5"
      >
        {hasUsageWindows ? (
          <p className="mb-2 text-2xs font-medium text-subtle-foreground">
            Quota used
          </p>
        ) : null}
        {notice !== null && notice.kind !== "loading" ? (
          <UsageNotice
            notice={notice}
            onRetry={reload}
            className={notice.kind === "stale" ? "mb-2" : undefined}
          />
        ) : null}
        {notice?.kind === "empty" ? null : notice?.kind === "loading" ? (
          <UsageSkeleton rows={3} />
        ) : isAllTab ? (
          <div className={cn(USAGE_GRID_CLASS_NAME, "gap-y-2.5")}>
            {providers.map((provider) => (
              <div
                key={provider.id}
                className="col-span-full grid grid-cols-subgrid gap-y-2 border-t border-sidebar-border pt-2.5 first:border-t-0 first:pt-0"
              >
                <ProviderAccounts
                  accounts={provider.accounts}
                  loading={snapshot.isRefreshing}
                  unavailable={unavailable}
                  onRename={onRename}
                />
              </div>
            ))}
          </div>
        ) : activeProvider === null ? null : (
          <div className={cn(USAGE_GRID_CLASS_NAME, "gap-y-2")}>
            <ProviderAccounts
              accounts={activeProvider.accounts}
              loading={snapshot.isRefreshing}
              unavailable={unavailable}
              onRename={onRename}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function ProviderUsageStatus(props: SidebarFooterDisclosureProps) {
  const pluginId = usePluginId();
  const { getUsage, renameAccount } = useService(UsageReports);
  const snapshot = useSyncExternalStore(
    subscribeStore,
    getStoreSnapshot,
    getStoreSnapshot,
  );
  const { threadId } = useBbContext();
  const sidebarThreads = useSidebarThreads();
  const threadMachineId = useMemo(
    () =>
      sidebarThreads.threads.find((thread) => thread.id === threadId)?.host
        ?.id ?? null,
    [sidebarThreads.threads, threadId],
  );
  const rename = useCallback(
    async (id: string, name: string) => {
      await renameAccount({ id, name });
      await refreshUsage({
        getUsage,
        force: false,
        machineIds: null,
        maxAgeMs: SAFETY_REFRESH_INTERVAL_MS,
        providerIds: [],
      });
    },
    [getUsage, renameAccount],
  );
  return (
    <ProviderUsageStatusContent
      {...props}
      getUsage={getUsage}
      snapshot={snapshot}
      threadMachineId={threadMachineId}
      machineSelectionStorageKey={`bb.${pluginId}.selected-machine.v1`}
      onRename={rename}
    />
  );
}

export default definePlugin({
  inject: [Shell, UsageReports],
  apply(ctx) {
    const { signal } = ctx;
    ctx.shell.settingsSection.add({
      id: "usage",
      component: UsageSettings,
    });
    ctx.shell.sidebarFooter.add({
      kind: "disclosure",
      id: "usage",
      label: "Provider usage",
      icon: "ChartColumn",
      component: ProviderUsageStatus,
    });
    ctx.effect(() => {
      let timer: number | null = null;
      let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
      let blurredAt: number | null = null;
      const scheduleSafetyRefresh = () => {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        if (signal.aborted || document.visibilityState !== "visible") return;
        timer = window.setTimeout(runSafetyRefresh, SAFETY_REFRESH_INTERVAL_MS);
      };
      const reconcile = (maxAgeMs: number, machineIds: string[] | null) => {
        void refreshUsage({
          getUsage: ctx.bbProviderUsageUsage.getUsage,
          force: false,
          machineIds,
          maxAgeMs,
          providerIds: [],
          signal,
        });
      };
      const runSafetyRefresh = () => {
        if (document.visibilityState === "visible") {
          reconcile(SAFETY_REFRESH_INTERVAL_MS, null);
        }
        scheduleSafetyRefresh();
      };
      const onActive = () => {
        const inactiveAt =
          hiddenAt === null
            ? blurredAt
            : blurredAt === null
              ? hiddenAt
              : Math.min(hiddenAt, blurredAt);
        hiddenAt = null;
        blurredAt = null;
        if (
          inactiveAt !== null &&
          Date.now() - inactiveAt >= FOCUS_MAX_AGE_MS
        ) {
          reconcile(FOCUS_MAX_AGE_MS, null);
        }
        scheduleSafetyRefresh();
      };
      const onVisibilityChange = () => {
        if (document.visibilityState === "hidden") {
          hiddenAt ??= Date.now();
          if (timer !== null) window.clearTimeout(timer);
          timer = null;
          return;
        }
        onActive();
      };
      const onBlur = () => {
        blurredAt ??= Date.now();
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("blur", onBlur);
      window.addEventListener("focus", onActive);
      reconcile(SAFETY_REFRESH_INTERVAL_MS, null);
      scheduleSafetyRefresh();
      return () => {
        if (timer !== null) window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("focus", onActive);
      };
    });
  },
});
