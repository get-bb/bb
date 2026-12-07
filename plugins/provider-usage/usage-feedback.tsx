import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { formatUsageObservedAt } from "./usage-format.js";
import type {
  UsageMachine,
  UsageProvider,
  UsageWindow,
} from "./usage-schema.js";

export const usageFeedbackMessages = {
  loading: "Loading usage…",
  noSources: "No usage sources available.",
  loadFailed: "Couldn’t load usage.",
  refreshFailed: "Couldn’t refresh. Showing last update.",
  unavailable: "Usage unavailable.",
  resetSinceUpdate: "Limits have reset since the last update.",
  noLimits: "No usage limits reported for this plan.",
} as const;

export function currentUsageWindows(
  windows: readonly UsageWindow[],
): UsageWindow[] {
  const now = Date.now();
  return windows.filter(
    (window) =>
      window.resetsAt === null || !(Date.parse(window.resetsAt) <= now),
  );
}

export function emptyWindowsMessage(reported: readonly UsageWindow[]): string {
  return reported.length === 0
    ? usageFeedbackMessages.noLimits
    : usageFeedbackMessages.resetSinceUpdate;
}

export function refreshErrorNotice(
  refreshError: string,
  showsWindows: boolean,
  observedAt?: number | null,
): string {
  if (!showsWindows) return refreshError;
  const observedLabel =
    typeof observedAt === "number" ? formatUsageObservedAt(observedAt) : null;
  return observedLabel
    ? `${refreshError} ${observedLabel}.`
    : `${refreshError} Showing last update.`;
}

export function hasReportedUsage(providers: readonly UsageProvider[]): boolean {
  return providers.some((provider) => provider.usage !== null);
}

export function emptyUsageMessage(machine: UsageMachine): string {
  return machine.id.startsWith("source:")
    ? "No accounts report usage yet. Configure accounts in the source plugin’s settings."
    : "No providers report usage limits on this machine.";
}

export function offlineUsageMessage(
  machine: UsageMachine,
  hasUsage: boolean,
): string {
  return hasUsage
    ? `${machine.displayName} is offline. Showing last update.`
    : `${machine.displayName} is offline. Usage will refresh when it reconnects.`;
}

export function UsageFeedback({
  message,
  loading = false,
  className,
}: {
  message: string;
  loading?: boolean;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-start text-xs text-muted-foreground",
        !loading && "gap-2 rounded-md bg-muted/60 px-2.5 py-2",
        className,
      )}
    >
      {loading ? null : (
        <Icon
          name="Info"
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0"
        />
      )}
      <span className="min-w-0 flex-1">{message}</span>
    </div>
  );
}
