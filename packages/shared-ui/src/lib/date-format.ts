function batchDateFormatter(options: Intl.DateTimeFormatOptions) {
  let formatter: Intl.DateTimeFormat | undefined;
  let batchZone: string | number | undefined;
  return (date: Date) => {
    if (Number.isNaN(date.getTime())) return date.toString();
    const zone = globalThis.process?.env?.TZ ?? new Date().getTimezoneOffset();
    if (formatter === undefined || zone !== batchZone) {
      batchZone = zone;
      formatter = new Intl.DateTimeFormat(undefined, options);
      queueMicrotask(() => {
        formatter = undefined;
      });
    }
    return formatter.format(date);
  };
}

export const formatMonthDay = batchDateFormatter({
  month: "short",
  day: "numeric",
});
export const formatFullDate = batchDateFormatter({
  month: "short",
  day: "numeric",
  year: "numeric",
});
export const formatClockTime = batchDateFormatter({
  hour: "numeric",
  minute: "2-digit",
});
export const formatTimeTitle = batchDateFormatter({
  dateStyle: "full",
  timeStyle: "long",
});
