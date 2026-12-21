import type { ThreadContextWindowUsage } from "@bb/server-contract";

const TOKEN_COMPACT_FORMATTER = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 0,
});

export function calculateContextWindowUsagePercent(
  usage: ThreadContextWindowUsage,
): number {
  if (usage.modelContextWindow <= 0) return 0;
  const ratio = usage.usedTokens / usage.modelContextWindow;
  const clampedRatio = Math.min(Math.max(ratio, 0), 1);
  return Math.round(clampedRatio * 100);
}

export function formatCompactTokenCount(value: number): string {
  const safeValue = Math.max(0, Math.round(value));
  return TOKEN_COMPACT_FORMATTER.format(safeValue).toLowerCase();
}

const costFormatters = new Map<
  number,
  { currency: string; formatter: Intl.NumberFormat }
>();

export function formatUsageCost(cost: {
  amount: number;
  currency: string;
}): string {
  try {
    const precision = cost.amount < 1 ? 4 : 2;
    const cached = costFormatters.get(precision);
    if (cached?.currency === cost.currency)
      return cached.formatter.format(cost.amount);
    const formatter = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: cost.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: precision,
    });
    costFormatters.set(precision, { currency: cost.currency, formatter });
    return formatter.format(cost.amount);
  } catch {
    return `${cost.amount} ${cost.currency}`;
  }
}
