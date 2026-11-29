import { ApiError } from "../../errors.js";

export interface UnreadableProcess {
  pid: number;
  comm: string | null;
  cmdline: string | null;
  cgroup: string | null;
  startTime: string | null;
}

export interface UnreadableAcknowledgement {
  pid: number;
  startTime: string | null;
}

export interface RecoveryUnreadableOptions {
  acknowledged: UnreadableAcknowledgement[];
  outsideDaemonCgroup: boolean;
}

export interface UnreadableClassification {
  remaining: UnreadableProcess[];
  mismatched: Array<{ process: UnreadableProcess; expected: string }>;
  acknowledged: UnreadableProcess[];
  outside: UnreadableProcess[];
}

const ACKNOWLEDGEMENT = /^(\d+)(?:@(\d+))?$/;
const MAX_CMDLINE_LENGTH = 200;

export function parseUnreadableAcknowledgements(
  value: string | undefined,
): UnreadableAcknowledgement[] {
  if (value === undefined) return [];
  const seen = new Set<number>();
  return value.split(",").map((entry) => {
    const match = ACKNOWLEDGEMENT.exec(entry.trim());
    const pid = match === null ? 0 : Number(match[1]);
    if (match === null || !Number.isSafeInteger(pid) || pid <= 0)
      throw new ApiError(
        400,
        "invalid_request",
        `ignoreUnreadable entries must be <pid> or <pid>@<start time>; got "${entry}"`,
      );
    if (seen.has(pid))
      throw new ApiError(
        400,
        "invalid_request",
        `ignoreUnreadable names pid ${pid} more than once`,
      );
    seen.add(pid);
    return { pid, startTime: match[2] ?? null };
  });
}

function withinCgroup(cgroup: string, root: string): boolean {
  return cgroup === root || cgroup.startsWith(root.replace(/\/$/, "") + "/");
}

function outsideDaemonCgroup(
  process: UnreadableProcess,
  daemonCgroup: string | null,
): boolean {
  return (
    daemonCgroup !== null &&
    process.cgroup !== null &&
    !withinCgroup(process.cgroup, daemonCgroup)
  );
}

export function classifyUnreadableProcesses(
  unreadable: UnreadableProcess[],
  daemonCgroup: string | null,
  options: RecoveryUnreadableOptions,
): UnreadableClassification {
  const result: UnreadableClassification = {
    remaining: [],
    mismatched: [],
    acknowledged: [],
    outside: [],
  };
  for (const process of unreadable) {
    const named = options.acknowledged.find(
      (entry) => entry.pid === process.pid,
    );
    if (named !== undefined) {
      if (named.startTime !== null && named.startTime !== process.startTime)
        result.mismatched.push({ process, expected: named.startTime });
      else result.acknowledged.push(process);
    } else if (
      options.outsideDaemonCgroup &&
      outsideDaemonCgroup(process, daemonCgroup)
    )
      result.outside.push(process);
    else result.remaining.push(process);
  }
  return result;
}

export function acknowledgementFor(process: UnreadableProcess): string {
  return process.startTime === null
    ? String(process.pid)
    : `${process.pid}@${process.startTime}`;
}

function shorten(value: string): string {
  return value.length > MAX_CMDLINE_LENGTH
    ? `${value.slice(0, MAX_CMDLINE_LENGTH)}…`
    : value;
}

export function describeUnreadableProcess(
  process: UnreadableProcess,
  options: { cmdline: boolean },
): string {
  const parts = [String(process.pid)];
  if (process.comm !== null) parts.push(process.comm);
  if (options.cmdline && process.cmdline !== null)
    parts.push(`[${shorten(process.cmdline)}]`);
  if (process.cgroup !== null) parts.push(`cgroup ${process.cgroup}`);
  if (process.startTime !== null) parts.push(`start ${process.startTime}`);
  return parts.join(" ");
}

export function describeUnreadableRefusal(
  classification: UnreadableClassification,
  where: string,
): string {
  if (classification.mismatched.length > 0)
    return `start time changed since the acknowledged inspection${where}: ${classification.mismatched
      .map(
        ({ process, expected }) =>
          `${process.pid} now has start ${process.startTime ?? "unknown"}, not ${expected}`,
      )
      .join("; ")}. Inspect again`;
  const named = classification.remaining
    .map((process) => describeUnreadableProcess(process, { cmdline: true }))
    .join("; ");
  const acknowledgement = classification.remaining
    .map(acknowledgementFor)
    .join(",");
  return `cannot inspect same-user processes${where} (${named}). If they are unrelated to this workspace, rerun with --ignore-unreadable ${acknowledgement} or, to ignore every unreadable process outside the host daemon's cgroup, --ignore-unreadable-outside-daemon-cgroup`;
}

export function describeAcknowledgedUnreadable(
  classification: UnreadableClassification,
  daemonCgroup: string | null,
): string[] {
  return [
    ...classification.acknowledged.map(
      (process) =>
        `${describeUnreadableProcess(process, { cmdline: false })} (named by the user)`,
    ),
    ...classification.outside.map(
      (process) =>
        `${describeUnreadableProcess(process, { cmdline: false })} (outside daemon cgroup ${daemonCgroup ?? "unknown"})`,
    ),
  ];
}
