import {
  formatClockTime,
  formatFullDate,
  formatMonthDay,
  formatTimeTitle,
} from "../../lib/date-format";

function formatMessageDay(date: Date, now: Date): string {
  if (date.toDateString() === now.toDateString()) {
    return "Today";
  }
  return date.getFullYear() === now.getFullYear()
    ? formatMonthDay(date)
    : formatFullDate(date);
}

export function formatShortMessageTime(timestamp: number, now: Date): string {
  const date = new Date(timestamp);
  const time = formatClockTime(date);
  return date.toDateString() === now.toDateString()
    ? time
    : `${formatMessageDay(date, now)}, ${time}`;
}

export function formatDayMessageTime(timestamp: number, now: Date): string {
  const date = new Date(timestamp);
  return `${formatMessageDay(date, now)}, ${formatClockTime(date)}`;
}

export function MessageTime({
  timestamp,
  label,
  className,
}: {
  timestamp: number;
  label: string;
  className?: string;
}) {
  const date = new Date(timestamp);
  return (
    <time
      className={className}
      dateTime={date.toISOString()}
      title={formatTimeTitle(date)}
    >
      {label}
    </time>
  );
}
