import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  useRpc,
  experimental_ProviderIcon as ProviderIcon,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { providerUsageRpcContract, UsageRequest } from "./server.js";
import {
  emptyUsageMessage,
  hasReportedUsage,
  offlineUsageMessage,
  UsageFeedback,
  currentUsageWindows,
  emptyWindowsMessage,
  refreshErrorNotice,
  usageFeedbackMessages,
} from "./usage-feedback.js";
import {
  selectUsageMachine,
  type UsageMachine,
  type UsageProvider,
  type ProviderUsage,
  type UsageSnapshot,
  type UsageWindow,
} from "./usage-schema.js";
function SettingsBadge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-2xs leading-none text-subtle-foreground">
      {children}
    </span>
  );
}

interface ProviderConfig {
  name: string;
  providerId: string;
  signInHint: string;
  expiredHint: string;
  provider: UsageProvider;
}

function barColorClass(usedPercent: number): string {
  if (usedPercent >= 95) {
    return "bg-destructive";
  }
  if (usedPercent >= 80) {
    return "bg-warning";
  }
  return "bg-primary";
}

function formatReset(resetsAt: string | null): string | null {
  if (!resetsAt) {
    return null;
  }
  const reset = new Date(resetsAt);
  if (Number.isNaN(reset.getTime())) {
    return null;
  }
  const diffMs = reset.getTime() - Date.now();
  if (diffMs <= 0) {
    return "Resetting now";
  }

  const diffMinutes = Math.round(diffMs / 60_000);
  if (diffMinutes < 60) {
    return `Resets in ${diffMinutes} min`;
  }

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    const minutes = diffMinutes % 60;
    return minutes > 0
      ? `Resets in ${diffHours} hr ${minutes} min`
      : `Resets in ${diffHours} hr`;
  }

  const withinWeek = diffMs < 7 * 24 * 60 * 60_000;
  const formatted = reset.toLocaleString(undefined, {
    weekday: withinWeek ? "short" : undefined,
    month: withinWeek ? undefined : "short",
    day: withinWeek ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Resets ${formatted}`;
}

function formatUsdCents(cents: number, alwaysShowCents: boolean): string {
  const hasFractionalDollar = cents % 100 !== 0;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: alwaysShowCents || hasFractionalDollar ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function usageWindowValue(window: UsageWindow): string {
  if (!window.cost) {
    return `${window.usedPercent}% used`;
  }
  return `${formatUsdCents(window.cost.usedUsdCents, true)} / ${formatUsdCents(window.cost.limitUsdCents, false)}`;
}

function UsageWindowRow({ window }: { window: UsageWindow }) {
  const reset = formatReset(window.resetsAt);
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-foreground">{window.label}</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {usageWindowValue(window)}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            barColorClass(window.usedPercent),
          )}
          style={{
            width: `${Math.min(100, Math.max(window.usedPercent, 2))}%`,
          }}
        />
      </div>
      {reset ? <p className="text-xs text-muted-foreground">{reset}</p> : null}
    </div>
  );
}

interface ProviderUsageBlockProps {
  observedAt?: number;
  refreshError?: string;
  accountLabel?: string;
  config: ProviderConfig;
  usage: ProviderUsage | undefined;
  isLoading: boolean;
  isError: boolean;
}

interface UsageLocation {
  id: string;
  name: string;
  kind: "host" | "source";
  disabled: boolean;
}

function UsageLocationPicker({
  locations,
  selectedLocationId,
  onSelectLocation,
}: {
  locations: readonly UsageLocation[];
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string) => void;
}) {
  const selectedLocation =
    locations.find((location) => location.id === selectedLocationId) ??
    locations[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-w-48 gap-1.5"
          aria-label="Usage source"
        >
          <Icon
            name={selectedLocation?.kind === "source" ? "Layers" : "Laptop"}
            className="size-3.5 shrink-0"
          />
          <span className="min-w-0 truncate">
            {selectedLocation?.name ?? "Source"}
          </span>
          <Icon name="ChevronDown" className="size-3.5 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle="Usage source">
        {locations.map((location) => {
          const connected = !location.disabled;
          return (
            <DropdownMenuItem
              key={location.id}
              disabled={!connected}
              onSelect={() => onSelectLocation(location.id)}
              className="flex items-center gap-2"
            >
              <Icon
                name={location.kind === "source" ? "Layers" : "Laptop"}
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate">{location.name}</span>
              {location.id === selectedLocation?.id ? (
                <Icon name="Check" className="size-3.5 shrink-0" />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProviderUsageBlock({
  observedAt,
  refreshError,
  accountLabel,
  config,
  usage,
  isLoading,
  isError,
}: ProviderUsageBlockProps) {
  const planLabel = usage?.status === "ok" ? usage.planLabel : null;
  const accountEmail =
    accountLabel ?? (usage?.status === "ok" ? usage.accountEmail : null);
  const headingId = useId();
  const showsUsageWindows =
    !isError &&
    usage?.status === "ok" &&
    currentUsageWindows(usage.windows).length > 0;

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3.5 py-3.5 first:pt-0 last:pb-0"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span aria-hidden="true" className="mt-0.5 shrink-0">
            <ProviderIcon
              providerKind="agent"
              provider={{ ...config.provider, id: config.providerId }}
              className="size-4"
            />
          </span>
          <div className="min-w-0 flex-1">
            <h3
              id={headingId}
              className="text-sm font-semibold text-foreground"
            >
              {config.name}
            </h3>
            {accountEmail && accountEmail !== config.name ? (
              <p className="truncate text-xs text-muted-foreground">
                {accountEmail}
              </p>
            ) : null}
            {refreshError ? (
              <p className="text-xs text-muted-foreground">
                {refreshErrorNotice(
                  refreshError,
                  showsUsageWindows,
                  observedAt,
                )}
              </p>
            ) : null}
            {!showsUsageWindows ? (
              <div className={accountEmail ? "mt-1.5" : undefined}>
                <ProviderUsageBody
                  config={config}
                  usage={usage}
                  isLoading={isLoading}
                  isError={isError}
                />
              </div>
            ) : null}
          </div>
        </div>
        {planLabel ? <SettingsBadge>{planLabel}</SettingsBadge> : null}
      </div>
      {showsUsageWindows ? (
        <div className="pl-6">
          <ProviderUsageBody
            config={config}
            usage={usage}
            isLoading={isLoading}
            isError={isError}
          />
        </div>
      ) : null}
    </section>
  );
}

function UsageResourceGroup({
  config,
  resources,
  isLoading,
  isError,
}: {
  config: ProviderConfig;
  resources: UsageProvider[];
  isLoading: boolean;
  isError: boolean;
}) {
  return (
    <div className="py-3.5 first:pt-0 last:pb-0">
      {resources.map((resource) => {
        const email =
          resource.usage?.status === "ok"
            ? (resource.usage.accountEmail ?? resource.accountLabel)
            : resource.accountLabel;
        const usage = resource.usage ?? undefined;
        return (
          <ProviderUsageBlock
            key={resource.id}
            observedAt={resource.observedAt}
            refreshError={resource.refreshError}
            accountLabel={email ?? undefined}
            config={config}
            usage={usage}
            isLoading={isLoading}
            isError={isError && usage === undefined}
          />
        );
      })}
    </div>
  );
}

function ProviderUsageBody({
  config,
  usage,
  isLoading,
  isError,
}: ProviderUsageBlockProps) {
  if (isError) {
    return (
      <p className="text-xs text-muted-foreground">
        {usageFeedbackMessages.unavailable}
      </p>
    );
  }
  if (!usage) {
    return (
      <p className="text-xs text-muted-foreground">
        {isLoading ? "Loading usage…" : "Usage not provided."}
      </p>
    );
  }
  switch (usage.status) {
    case "ok": {
      const windows = currentUsageWindows(usage.windows);
      if (windows.length === 0) {
        return (
          <p className="text-xs text-muted-foreground">
            {emptyWindowsMessage(usage.windows)}
          </p>
        );
      }
      return (
        <div className="space-y-3.5">
          {windows.map((window) => (
            <UsageWindowRow key={window.label} window={window} />
          ))}
        </div>
      );
    }
    case "not_installed":
      return (
        <p className="text-xs text-muted-foreground">
          Not installed on this machine.
        </p>
      );
    case "unauthenticated":
      return (
        <p className="text-xs text-muted-foreground">{config.signInHint}</p>
      );
    case "expired":
      return (
        <p className="text-xs text-muted-foreground">{config.expiredHint}</p>
      );
    case "error":
      return <p className="text-xs text-muted-foreground">{usage.message}</p>;
    default:
      return null;
  }
}

export function UsageSettingsContent({
  machines,
  selectedId,
  loading,
  error,
  onSelect,
  onRefresh,
}: {
  machines: UsageMachine[];
  selectedId: string | null;
  loading: boolean;
  error: boolean;
  onSelect: (machineId: string) => void;
  onRefresh: () => void;
}) {
  const selected = selectUsageMachine(machines, selectedId, null);
  const groups = new Map<string, UsageProvider[]>();
  for (const provider of selected?.providers ?? []) {
    if (provider.usage?.status === "not_installed") continue;
    const group = groups.get(provider.providerId);
    if (group) group.push(provider);
    else groups.set(provider.providerId, [provider]);
  }
  const notice =
    selected?.status === "disconnected"
      ? offlineUsageMessage(selected, hasReportedUsage(selected.providers))
      : error || selected?.error
        ? hasReportedUsage(selected?.providers ?? [])
          ? usageFeedbackMessages.refreshFailed
          : usageFeedbackMessages.loadFailed
        : selected === null
          ? loading
            ? usageFeedbackMessages.loading
            : usageFeedbackMessages.noSources
          : groups.size === 0
            ? emptyUsageMessage(selected)
            : null;
  return (
    <section className="@container/usage-settings space-y-3">
      <div
        className={cn(
          machines.length > 1
            ? "flex flex-col gap-3 @min-[36rem]/usage-settings:flex-row @min-[36rem]/usage-settings:justify-between @min-[36rem]/usage-settings:gap-4 @min-[36rem]/usage-settings:items-start"
            : "flex flex-row items-start justify-between gap-4",
        )}
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="min-w-0 text-sm font-semibold text-foreground">
              Usage limits
            </h2>
          </div>
          <p className="mt-0.5 text-xs leading-snug text-subtle-foreground/75">
            Your provider subscription usage.
          </p>
        </div>
        <div className="shrink-0 self-start">
          <div className="flex items-center gap-1">
            {machines.length > 1 ? (
              <UsageLocationPicker
                locations={machines.map((machine) => ({
                  id: machine.id,
                  name: machine.displayName,
                  kind: machine.id.startsWith("source:") ? "source" : "host",
                  disabled: machine.status !== "connected",
                }))}
                selectedLocationId={selected?.id ?? null}
                onSelectLocation={onSelect}
              />
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-foreground"
              disabled={loading}
              onClick={onRefresh}
              aria-label={
                loading ? "Reloading usage data" : "Reload usage data"
              }
            >
              <Icon
                name="RotateCcw"
                className={cn("size-3.5", loading && "animate-spin")}
              />
            </Button>
          </div>
        </div>
      </div>
      <div className="rounded-lg border border-border bg-card px-4 py-3.5">
        {notice ? (
          <UsageFeedback
            message={notice}
            loading={notice === usageFeedbackMessages.loading}
            className={groups.size > 0 ? "mb-3" : undefined}
          />
        ) : null}
        <div className="divide-y divide-border">
          {[...groups].map(([id, resources]) => {
            const provider = resources[0]!;
            return (
              <UsageResourceGroup
                key={id}
                config={{
                  name: provider.displayName,
                  providerId: id,
                  signInHint: provider.signInHint,
                  expiredHint: provider.expiredHint,
                  provider,
                }}
                resources={resources}
                isLoading={loading}
                isError={error || Boolean(selected?.error)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

interface UsageLoadTarget {
  disposed: () => boolean;
  setMachines: (machines: UsageMachine[]) => void;
  setError: (error: boolean) => void;
}

export async function loadUsage(
  getUsage: (input: UsageRequest) => Promise<UsageSnapshot>,
  selectedId: string | null,
  force: boolean,
  target: UsageLoadTarget,
): Promise<void> {
  target.setError(false);
  try {
    const inventory = await getUsage({
      force: false,
      machineIds: null,
      providerIds: [],
      maxAgeMs: 60_000,
    });
    if (target.disposed()) return;
    target.setMachines(inventory.machines);
    const selected = selectUsageMachine(inventory.machines, selectedId, null);
    const providerIds = [
      ...new Set(selected?.providers.map((provider) => provider.providerId)),
    ];
    if (selected && selected.status === "connected" && providerIds.length > 0) {
      const result = await getUsage({
        force,
        machineIds: [selected.id],
        providerIds,
        maxAgeMs: 60_000,
      });
      if (target.disposed()) return;
      target.setMachines(result.machines);
    }
  } catch {
    if (!target.disposed()) target.setError(true);
  }
}

export function UsageSettings() {
  const rpc = useRpc<typeof providerUsageRpcContract>();
  const [machines, setMachines] = useState<UsageMachine[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const forceGeneration = useRef(0);
  useEffect(() => {
    let disposed = false;
    let running = false;
    const force = refresh > forceGeneration.current;
    forceGeneration.current = refresh;
    async function load(force: boolean) {
      if (running) return;
      running = true;
      setLoading(true);
      try {
        await loadUsage(
          (input) => rpc.call("getUsage", input),
          selectedId,
          force,
          { disposed: () => disposed, setMachines, setError },
        );
      } finally {
        running = false;
        if (!disposed) setLoading(false);
      }
    }
    void load(force);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, 60_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [rpc, selectedId, refresh]);
  return (
    <UsageSettingsContent
      machines={machines}
      selectedId={selectedId}
      loading={loading}
      error={error}
      onSelect={setSelectedId}
      onRefresh={() => setRefresh((value) => value + 1)}
    />
  );
}
