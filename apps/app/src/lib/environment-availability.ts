import type { Environment, Host } from "@bb/domain";
import { machinePhaseLabel } from "@/components/machines/machine-status";

export function environmentUnavailableLabel(
  environment: Pick<Environment, "status" | "hostLifecycle">,
  host: Pick<Host, "status" | "lifecycle"> | null,
): string | null {
  if (environment.hostLifecycle === "removed") return "Machine removed";
  if (environment.status === "destroyed") return "Removed";
  if (environment.status === "error") return "Failed";
  if (environment.status !== "ready") return "Provisioning";
  if (host === null) {
    if (environment.hostLifecycle === "removing") return "Removing";
    if (environment.hostLifecycle === "cleanup-failed") return "Cleanup failed";
    return "Offline";
  }
  return (
    machinePhaseLabel(host.lifecycle) ??
    (host.status === "connected" ? null : "Offline")
  );
}
