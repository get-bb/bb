import {
  socketRpcTimeBoundsMs,
  type SocketRpcUsage,
  type SocketRpcUsageKey,
} from "@bb/server-contract";
import { sdk } from "@/lib/sdk";

const REPORT_INTERVAL_MS = 15 * 60_000;

let usage: SocketRpcUsage = {};
let timer: ReturnType<typeof setTimeout> | undefined;

export function reportSocketRpcUsage(): void {
  clearTimeout(timer);
  timer = undefined;
  if (Object.keys(usage).length === 0) return;
  const properties = usage;
  usage = {};
  void sdk.system
    .experimental_recordTelemetryEvent(
      { name: "connect_socket_usage", properties },
      { keepalive: true },
    )
    .catch(() => undefined);
}

export function countSocketRpc(key: SocketRpcUsageKey): void {
  usage[key] = (usage[key] ?? 0) + 1;
  timer ??= setTimeout(reportSocketRpcUsage, REPORT_INTERVAL_MS);
}

export function countSocketRpcResponse(
  sentOver: "socket" | "http",
  response: Pick<Response, "status">,
  startedAt: number,
): void {
  const elapsed = performance.now() - startedAt;
  const bound = socketRpcTimeBoundsMs.find((limit) => elapsed < limit);
  countSocketRpc(
    bound === undefined ? `${sentOver}_slower` : `${sentOver}_under_${bound}ms`,
  );
  if (response.status >= 500) countSocketRpc(`${sentOver}_errors`);
}
