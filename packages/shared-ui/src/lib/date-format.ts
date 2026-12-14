function batchDateFormatter(options: Intl.DateTimeFormatOptions) {
  let formatter: Intl.DateTimeFormat | undefined;
  return (date: Date) => {
    if (Number.isNaN(date.getTime())) return date.toString();
    if (formatter === undefined) {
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
