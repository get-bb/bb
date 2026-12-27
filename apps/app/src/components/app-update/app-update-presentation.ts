import { z } from "zod";
import type {
  SystemAppUpdateAvailable,
  SystemAppUpdateResult,
  SystemAppUpdateRevision,
  SystemAppUpdateStatus,
} from "@bb/server-contract";
import { asHttpError } from "@bb/app-kit/http-error";

export interface AppUpdateResultPresentation {
  description: string | null;
  title: string;
  tone: "error" | "success";
}

export function formatAppUpdateRevision(
  revision: SystemAppUpdateRevision,
): string {
  return revision.commit === null
    ? revision.version
    : revision.commit.slice(0, 7);
}

export function formatAppUpdateTarget(
  available: SystemAppUpdateAvailable,
): string {
  if (available.commit === null) return available.version;
  const count = available.commitCount ?? 0;
  return `${available.commit.slice(0, 7)} (+${String(count)} commit${count === 1 ? "" : "s"})`;
}

export function describeAppUpdateResult(
  result: SystemAppUpdateResult,
): AppUpdateResultPresentation {
  const target = formatAppUpdateRevision(result.to);
  switch (result.outcome) {
    case "updated":
      return {
        description: null,
        title: `Updated bb to ${target}`,
        tone: "success",
      };
    case "failed":
      return {
        description: result.message,
        title: `Update to ${target} failed`,
        tone: "error",
      };
  }
}

export function pendingAppUpdateResult(
  status: SystemAppUpdateStatus | undefined,
): SystemAppUpdateResult | null {
  const result = status?.lastResult ?? null;
  return result === null || result.acknowledged ? null : result;
}

export function isDesktopOwnedServer(status: SystemAppUpdateStatus): boolean {
  return (
    status.support.kind === "unsupported" && status.support.reason === "desktop"
  );
}

export function hasActionableReleaseUpdate(
  status: SystemAppUpdateStatus | undefined,
): boolean {
  return (
    status !== undefined &&
    ((status.support.kind === "supported" && status.support.mode === "npm") ||
      status.desktopUpdateSupported === true) &&
    status.available !== null &&
    status.blocked === null
  );
}

export function restartingActivity(
  status: SystemAppUpdateStatus | undefined,
): { startedAt: string; targetRevision: string } | null {
  return status?.activity.phase === "restarting"
    ? {
        startedAt: status.activity.startedAt,
        targetRevision: formatAppUpdateRevision({
          commit: status.activity.targetCommit,
          version: status.activity.targetVersion,
        }),
      }
    : null;
}

export function appUpdateRevisionKey(status: SystemAppUpdateStatus): string {
  return `${status.current.version}:${status.current.commit ?? ""}`;
}

const threadsRunningErrorBodySchema = z.object({
  code: z.literal("threads_running"),
  details: z.object({ runningThreadCount: z.number().int().positive() }),
});

export function runningThreadCountFromError(error: unknown): number | null {
  const httpError = asHttpError(error);
  if (httpError === null) return null;
  const parsed = threadsRunningErrorBodySchema.safeParse(httpError.body);
  return parsed.success ? parsed.data.details.runningThreadCount : null;
}

export function runningThreadsCaption(count: number): string {
  return `${String(count)} thread${count === 1 ? "" : "s"} running`;
}

export function scheduledAppUpdateCaption(
  count: number,
  requiredIdleMs: number,
): string {
  if (requiredIdleMs >= 60_000) {
    const minutes = Math.round(requiredIdleMs / 60_000);
    const idle = `${String(minutes)} minute${minutes === 1 ? "" : "s"}`;
    return count === 0
      ? `Updates once no thread has run for ${idle}`
      : `Updates once no thread has run for ${idle} (${String(count)} running)`;
  }
  return count === 0
    ? "All threads are idle; updating shortly"
    : `Updates when all threads are idle (${String(count)} running)`;
}

export function runningThreadsWarning(
  count: number,
  threadsResume: boolean,
): string {
  const running = `${String(count)} thread${count === 1 ? " is" : "s are"} running.`;
  return threadsResume
    ? `${running} Updating restarts bb, and ${count === 1 ? "it resumes" : "they resume"} after the update.`
    : `${running} Updating restarts bb and interrupts ${count === 1 ? "it" : "them"}.`;
}
