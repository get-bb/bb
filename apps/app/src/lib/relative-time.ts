import { getUiLocale, uiLocaleTag } from "./ui-i18n";

interface FormatRelativeTimeArgs {
  timestamp: number;
  now: number;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export function formatRelativeTime({
  timestamp,
  now,
}: FormatRelativeTimeArgs): string {
  const japanese = getUiLocale() === "ja";
  const diffMs = now - timestamp;
  if (diffMs < MINUTE_MS) {
    return japanese ? "たった今" : "just now";
  }
  if (diffMs < HOUR_MS) {
    const minutes = Math.floor(diffMs / MINUTE_MS);
    return japanese ? `${minutes}分前` : `${minutes}m ago`;
  }
  if (diffMs < DAY_MS) {
    const hours = Math.floor(diffMs / HOUR_MS);
    return japanese ? `${hours}時間前` : `${hours}h ago`;
  }
  const days = Math.floor(diffMs / DAY_MS);
  if (days === 1) {
    return japanese ? "昨日" : "Yesterday";
  }
  if (diffMs < WEEK_MS) {
    return japanese ? `${days}日前` : `${days}d ago`;
  }
  if (diffMs < 5 * WEEK_MS) {
    const weeks = Math.floor(diffMs / WEEK_MS);
    return japanese ? `${weeks}週間前` : `${weeks}w ago`;
  }
  return new Date(timestamp).toLocaleDateString(uiLocaleTag(), {
    month: "short",
    day: "numeric",
  });
}

interface FormatScheduledTimeArgs {
  timestamp: number;
  now: number;
}

export function formatScheduledTime({
  timestamp,
  now,
}: FormatScheduledTimeArgs): string {
  const japanese = getUiLocale() === "ja";
  const target = new Date(timestamp);
  const clock = target.toLocaleTimeString(uiLocaleTag(), {
    hour: "numeric",
    minute: "2-digit",
  });
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const startOfTarget = new Date(timestamp);
  startOfTarget.setHours(0, 0, 0, 0);
  const daysAhead = Math.round(
    (startOfTarget.getTime() - startOfToday.getTime()) / DAY_MS,
  );
  if (daysAhead === 0) {
    return clock;
  }
  if (daysAhead === 1) {
    return japanese ? `明日 ${clock}` : `Tomorrow ${clock}`;
  }
  const date = target.toLocaleDateString(uiLocaleTag(), {
    month: "short",
    day: "numeric",
  });
  return `${date} ${clock}`;
}
