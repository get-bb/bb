import {
  RESTART_RESUME_RETRY_REASON,
  type QueuedMessagePayload,
  type QueuedMessageWaitingOn,
  type ThreadStatus,
} from "@bb/domain";
import type { IconName } from "@bb/shared-ui/icon";
import { formatScheduledTime } from "@/lib/relative-time";

const SUPERSEDED_WAIT_LINE = "Not sent · a newer message was sent after it";
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function formatQueuedMessageCountdown(
  remainingMs: number,
): string | null {
  if (remainingMs <= 0) return null;
  if (remainingMs < MINUTE_MS) {
    return `in ${Math.ceil(remainingMs / 1000)}s`;
  }
  if (remainingMs < HOUR_MS) {
    return `in ${Math.floor(remainingMs / MINUTE_MS)}m`;
  }
  if (remainingMs < DAY_MS) {
    return `in ${Math.floor(remainingMs / HOUR_MS)}h`;
  }
  return `in ${Math.floor(remainingMs / DAY_MS)}d`;
}

function isBetweenTurns(threadStatus: ThreadStatus): boolean {
  return threadStatus === "idle" || threadStatus === "error";
}

export function isQueuedMessageSendNowAllowed({
  waitingOn,
  failureReason,
  threadStatus,
}: {
  waitingOn: QueuedMessageWaitingOn | null;
  failureReason: string | null;
  threadStatus: ThreadStatus;
}): boolean {
  if (failureReason !== null) return true;
  if (waitingOn === null) return true;
  switch (waitingOn.kind) {
    case "provisioning":
    case "host-offline":
    case "interaction":
    case "app-update":
      return false;
    case "turn-starting":
      return isBetweenTurns(threadStatus);
    case "stopping":
      return false;
    case "time":
    case "plugin":
    case "thread-busy":
    case "superseded":
      return true;
  }
}

export function queuedMessageHasWaitLine(args: {
  failureReason: string | null;
  payload: QueuedMessagePayload;
  waitingOn: QueuedMessageWaitingOn | null;
}): boolean {
  if (args.failureReason !== null) return true;
  if (args.payload.kind === "retry") return true;
  if (args.waitingOn === null) return false;
  return args.waitingOn.kind !== "thread-busy";
}

export function queuedMessageWaitIcon(args: {
  failureReason: string | null;
  payload: QueuedMessagePayload;
  waitingOn: QueuedMessageWaitingOn | null;
}): IconName | null {
  if (args.failureReason !== null) return "AlertCircle";
  if (args.waitingOn?.kind === "superseded") return "AlertCircle";
  if (args.payload.kind === "retry") return "RotateCcw";
  if (args.waitingOn === null) return null;
  switch (args.waitingOn.kind) {
    case "thread-busy":
      return null;
    case "stopping":
    case "turn-starting":
      return "TimeSchedule";
    case "time":
      return "TimeSchedule";
    case "provisioning":
      return "Folder";
    case "host-offline":
      return "CloudOff";
    case "interaction":
      return "CircleQuestion";
    case "app-update":
      return "Download";
    case "plugin":
      return null;
  }
}

export interface DescribeQueuedMessageWaitArgs {
  failureReason: string | null;
  now: number;
  payload: QueuedMessagePayload;
  pluginDisplayName: string | null;
  sendAt: number | null;
  threadStatus: ThreadStatus;
  waitingOn: QueuedMessageWaitingOn | null;
}

export function queuedMessageFallbackTitle(args: {
  createdAt: number;
  now: number;
  payload: QueuedMessagePayload;
}): string {
  if (args.payload.kind !== "retry") return "Queued message";
  if (args.payload.reason === RESTART_RESUME_RETRY_REASON) {
    return `Resume after ${RESTART_RESUME_RETRY_REASON}`;
  }
  return `Retry failed turn from ${formatScheduledTime({
    now: args.now,
    timestamp: args.createdAt,
  })}`;
}

export function describeQueuedMessageWait(
  args: DescribeQueuedMessageWaitArgs,
): string | null {
  if (args.failureReason !== null) return args.failureReason;
  if (args.waitingOn?.kind === "superseded") return SUPERSEDED_WAIT_LINE;

  if (args.payload.kind === "retry") {
    const resume = args.payload.reason === RESTART_RESUME_RETRY_REASON;
    const parts: string[] = resume ? [] : [args.payload.reason];
    if (args.waitingOn?.kind === "plugin") {
      parts.push(
        `held by ${args.pluginDisplayName ?? args.waitingOn.pluginId} · ${args.waitingOn.reason}`,
      );
    }
    if (args.sendAt !== null) {
      parts.push(
        `${resume ? "resuming" : "retrying"} at ${formatScheduledTime({ now: args.now, timestamp: args.sendAt })}`,
      );
    }
    parts.push(`attempt ${args.payload.attempt}`);
    return parts.join(" · ");
  }

  if (!queuedMessageHasWaitLine(args)) return null;
  if (args.waitingOn === null) return null;
  switch (args.waitingOn.kind) {
    case "thread-busy":
      return null;
    case "turn-starting":
      return isBetweenTurns(args.threadStatus)
        ? "Sends on the next turn"
        : "Waiting for turn to start";
    case "stopping":
      return "Sending when the thread stops";
    case "time":
      return args.sendAt === null
        ? "Scheduled"
        : `Scheduled for ${formatScheduledTime({ now: args.now, timestamp: args.sendAt })}`;
    case "provisioning":
      return "Waiting for environment";
    case "host-offline":
      return `Waiting for ${args.waitingOn.hostName} to be ready`;
    case "interaction":
      return "Waiting for your reply";
    case "app-update":
      return "Sending after bb restarts to update";
    case "plugin":
      return `Held by ${args.pluginDisplayName ?? args.waitingOn.pluginId} · ${args.waitingOn.reason}`;
  }
}

export function queuedMessageCountdownInstant(args: {
  payload: QueuedMessagePayload;
  sendAt: number | null;
  waitingOn: QueuedMessageWaitingOn | null;
}): number | null {
  if (args.payload.kind === "retry") return null;
  if (args.waitingOn === null || args.waitingOn.kind !== "time") return null;
  return args.sendAt;
}
