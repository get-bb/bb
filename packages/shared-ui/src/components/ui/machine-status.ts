import type { Host, MachineLifecycle } from "@bb/domain";
import { formatRelativeTime } from "../../lib/relative-time";

export type MachineStatusTone = "online" | "attention" | "failed" | "offline";

export function machinePhaseLabel(
  lifecycle: MachineLifecycle,
): "Paused" | "Pausing" | "Resuming" | "Removing" | "Cleanup failed" | null {
  if (
    lifecycle.phase === "removing" &&
    lifecycle.teardown?.status === "failed"
  ) {
    return "Cleanup failed";
  }
  if (lifecycle.phase === "suspending") return "Pausing";
  if (lifecycle.phase === "suspended") return "Paused";
  if (lifecycle.phase === "resuming") return "Resuming";
  if (lifecycle.phase === "removing") return "Removing";
  return null;
}

export function machineStatusTone(host: Host): MachineStatusTone {
  if (machinePhaseLabel(host.lifecycle) === "Cleanup failed") return "failed";
  if (
    host.lifecycle.phase === "removing" ||
    host.lifecycle.phase === "suspending" ||
    host.lifecycle.phase === "resuming"
  )
    return "attention";
  return host.status === "connected" ? "online" : "offline";
}

export function machineStatusLabel({
  host,
  now,
}: {
  host: Host;
  now: number;
}): string {
  const parts: string[] = [];
  const phase = machinePhaseLabel(host.lifecycle);
  parts.push(phase ?? (host.status === "connected" ? "Online" : "Offline"));
  if (host.lifecycle.message !== null) parts.push(host.lifecycle.message);
  else if (host.status !== "connected" && host.lastSeenAt !== null) {
    parts.push(
      `last seen ${formatRelativeTime({ timestamp: host.lastSeenAt, now })}`,
    );
  }
  return parts.join(" · ");
}

export function canReconnectMachine(host: Host): boolean {
  return host.status !== "connected" && host.lifecycle.phase === "active";
}

export function canForceRemoveMachine(host: Host): boolean {
  return (
    host.status !== "connected" &&
    host.lifecycle.phase === "removing" &&
    host.lifecycle.teardown?.status === "failed"
  );
}

export function machineAttentionIssue(
  host: Host,
): { key: string; label: string; offline: boolean } | null {
  if (host.type === "ephemeral") return null;
  if (
    host.lifecycle.phase === "removing" &&
    host.lifecycle.teardown?.status === "failed"
  ) {
    return {
      key: JSON.stringify([
        host.id,
        "cleanup-failed",
        host.lifecycle.teardown.attempt,
        host.lifecycle.message,
      ]),
      label: `${host.name} cleanup failed`,
      offline: false,
    };
  }
  if (
    host.lifecycle.phase !== "active" ||
    host.status === "connected" ||
    !host.warnWhenOffline
  ) {
    return null;
  }
  return {
    key: JSON.stringify([host.id, "offline", host.lastSeenAt]),
    label: `${host.name} is offline`,
    offline: true,
  };
}
