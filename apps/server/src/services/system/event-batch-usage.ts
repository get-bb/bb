import type { ServerLogger } from "../../types.js";
import type { TelemetryService } from "./telemetry.js";

const REPORT_INTERVAL_MS = 10 * 60_000;

export type EventBatchUsage = Partial<
  Record<
    "socket_batches" | "socket_failed" | "http_batches" | "http_retries",
    number
  >
>;

export function createEventBatchCounter(deps: {
  logger: Pick<ServerLogger, "info">;
  telemetry: Pick<TelemetryService, "capture">;
  isEnabled: () => boolean;
}): (key: keyof EventBatchUsage) => void {
  let usage: EventBatchUsage = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  function report() {
    const properties = usage;
    usage = {};
    timer = undefined;
    if (!deps.isEnabled()) return;
    deps.logger.info(properties, "Connect event socket usage");
    deps.telemetry.capture({
      name: "connect_event_socket_usage",
      properties,
    });
  }
  return (key) => {
    usage[key] = (usage[key] ?? 0) + 1;
    timer ??= setTimeout(report, REPORT_INTERVAL_MS).unref();
  };
}
