export function usageBarColorClass(usedPercent: number): string {
  if (usedPercent >= 95) return "bg-destructive";
  if (usedPercent >= 80) return "bg-warning";
  return "bg-primary";
}

export function formatUsageReset(resetsAt: string | null): string | null {
  if (resetsAt === null) return null;
  const reset = new Date(resetsAt);
  if (Number.isNaN(reset.getTime())) return null;
  const diffMs = reset.getTime() - Date.now();
  if (diffMs <= 0) return "Resetting now";
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 60) return `Resets in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const remainingMinutes = minutes % 60;
    return remainingMinutes === 0
      ? `Resets in ${hours} hr`
      : `Resets in ${hours} hr ${remainingMinutes} min`;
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

export function formatUsageObservedAt(observedAt: number): string | null {
  if (!Number.isFinite(observedAt)) return null;
  const observed = new Date(observedAt);
  if (Number.isNaN(observed.getTime())) return null;
  const formatted = observed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Last observed ${formatted}`;
}

function dollarFormatter(minimumFractionDigits: number) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits,
    maximumFractionDigits: 2,
  });
}

let dollars: Intl.NumberFormat | undefined;
let dollarsWithCents: Intl.NumberFormat | undefined;

export function formatUsdCents(
  cents: number,
  alwaysShowCents: boolean,
): string {
  const formatter =
    alwaysShowCents || cents % 100 !== 0
      ? (dollarsWithCents ??= dollarFormatter(2))
      : (dollars ??= dollarFormatter(0));
  return formatter.format(cents / 100);
}
