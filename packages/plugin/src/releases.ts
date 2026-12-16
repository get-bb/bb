import { defineService, local } from "./contract.js";
export interface VersionInfo {
  currentCommit: string | null;
  installKind: "desktop" | "npm" | "source" | null;
  currentVersion: string;
  latestVersion: string | null;
  source: "npm";
  updateAvailable: boolean;
  isDevelopment: boolean;
  upgradeCommand: string;
}
export interface MobileVersions {
  android: {
    version: string;
    versionCode: number;
    size: number;
    sha256: string;
    updatedAt: string;
  } | null;
}
export const Releases = defineService("system/releases", {
  version:
    local<
      (
        input?: { force?: boolean },
        signal?: AbortSignal,
      ) => Promise<VersionInfo>
    >(),
  mobileDownloads: local<() => { ios: string; android: string }>(),
  mobileReleases: local<() => Promise<MobileVersions>>(),
});

type Revision = { commit: string | null; version: string };
type UpdateActivity =
  | { phase: "idle" }
  | {
      phase: "preparing";
      output: string[];
      startedAt: string;
      step: string;
      targetVersion: string;
    }
  | {
      phase: "restarting";
      startedAt: string;
      targetCommit: string | null;
      targetVersion: string;
    };
export interface UpdateInfo {
  desktopUpdateSupported?: true;
  activity: UpdateActivity;
  autoUpdate: boolean;
  available:
    | (Revision & {
        behindSince: string | null;
        channel: "latest" | "nightly" | "main";
        commitCount: number | null;
        subjects: string[];
      })
    | null;
  availableSkipped: boolean;
  blocked: {
    message: string;
    reason:
      | "detached-head"
      | "not-on-main"
      | "uncommitted-changes"
      | "diverged"
      | "fetch-failed";
  } | null;
  current: Revision;
  lastResult: {
    acknowledged: boolean;
    finishedAt: string;
    from: Revision;
    id: string;
    logTail: string[];
    message: string | null;
    outcome: "updated" | "failed";
    phase: "prepare" | "install" | "startup" | null;
    to: Revision;
  } | null;
  runningThreadCount: number;
  scheduled: { requestedAt: string; requiredIdleMs: number } | null;
  support:
    | { kind: "supported"; mode: "npm" | "source" }
    | { kind: "unsupported"; reason: "development" | "desktop" | "unmanaged" };
}
export const AppUpdates = defineService("system/updates", {
  check:
    local<
      (input?: { force?: boolean }, signal?: AbortSignal) => Promise<UpdateInfo>
    >(),
});
export const UpdateSchedule = defineService("system/update-schedule", {
  schedule: local<() => Promise<UpdateInfo>>(),
  cancel: local<() => Promise<UpdateInfo>>(),
  setAuto: local<(enabled: boolean) => Promise<UpdateInfo>>(),
});
export const UpdateResults = defineService("system/update-results", {
  acknowledge: local<(resultId: string) => Promise<UpdateInfo>>(),
});
export const AppUpgrade = defineService("system/upgrade", {
  apply:
    local<
      (input: { confirmInterruptingThreads: boolean }) => Promise<UpdateInfo>
    >(),
});
