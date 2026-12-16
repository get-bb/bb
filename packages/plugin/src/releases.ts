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
