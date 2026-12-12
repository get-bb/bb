import type { ReactNode } from "react";
import type { Host } from "@bb/domain";
import type { SystemAppUpdateStatus } from "@bb/server-contract";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type ProviderCliKey,
} from "@bb/host-daemon-contract";
import type { ProviderCliIssue } from "@/components/provider-cli/provider-cli-install";
import type { ProviderCliInstallFailure } from "@/components/provider-cli/provider-cli-install-store";
import {
  buildUpdateInventoryPlugins,
  type UpdateInventoryMachine,
} from "@/hooks/useUpdateInventory";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import {
  makeHost,
  makeProviderCliStatus,
} from "../../../.ladle/story-fixtures";
import type { MobileAppInstall } from "@/lib/native-shell/mobile-app-update";
import { StoryCard, StoryRow } from "../../../.ladle/story-card";
import { ReleaseNotesPanel } from "./ReleaseNotesPanel";
import {
  BbAppUpdateRows,
  BbUpdatesCard,
  MachineUpdateRow,
  MobileAppUpdateRow,
  PluginUpdatesSection,
  ProviderCliUpdatesSection,
  UpdatePreferencesSection,
} from "./UpdatesSettingsSection";

export default {
  title: "settings/Updates",
};

const noop = () => {};

function storyReleaseNotes(version: string, expanded = false) {
  return {
    version,
    panelId: `story-release-notes-${version}`,
    expanded,
    onToggle: noop,
  };
}
const SOURCE_FROM_COMMIT = "916d684a1b2c3d4e5f60718293a4b5c6d7e8f901";
const SOURCE_INCOMING_SUBJECTS = [
  "Wait for a moved server's ready state on desktop, with one shared health probe (#6757)",
  "Use launcher resolution for the desktop local server URL (#6758)",
  "Show all changes in the thread context card's diff stats (#6848)",
  "Cancel dnd-kit drags released before the drag-start render (#6847)",
  "Add @neoromantic to allow list",
  "Let queued messages change their send time and execution options (#6750)",
];

const SOURCE_TO_COMMIT = "1555ccfc15a1b2c3d4e5f60718293a4b5c6d7e8f";
const NO_JOBS: ReadonlySet<string> = new Set();
const NO_FAILURES: ReadonlyMap<string, ProviderCliInstallFailure> = new Map();
const STORY_NOW = 1_800_000_000_000;

const NPM_VERSION = {
  currentVersion: "0.38.0",
  latestVersion: "0.38.0",
  currentCommit: null,
  installKind: "npm" as const,
  source: "npm" as const,
  updateAvailable: false,
  isDevelopment: false,
  upgradeCommand: "npx bb-app@latest",
};

const IN_APP_UPDATE: SystemAppUpdateStatus = {
  activity: { phase: "idle" },
  available: {
    behindSince: null,
    channel: "latest",
    commit: null,
    commitCount: null,
    subjects: [],
    version: "0.39.0",
  },
  blocked: null,
  current: { commit: null, version: "0.38.0" },
  lastResult: null,
  autoUpdate: false,
  availableSkipped: false,
  runningThreadCount: 0,
  scheduled: null,
  support: { kind: "supported", mode: "npm" },
};

const SOURCE_VERSION = {
  ...NPM_VERSION,
  currentVersion: "0.48.0",
  currentCommit: SOURCE_FROM_COMMIT,
  installKind: "source",
  latestVersion: null,
} as const;

const SOURCE_UPDATE: SystemAppUpdateStatus = {
  ...IN_APP_UPDATE,
  available: {
    behindSince: "2026-11-02T12:00:00.000Z",
    channel: "main",
    commit: SOURCE_TO_COMMIT,
    commitCount: 41,
    subjects: SOURCE_INCOMING_SUBJECTS,
    version: "0.48.0",
  },
  current: { commit: SOURCE_FROM_COMMIT, version: "0.48.0" },
  support: { kind: "supported", mode: "source" },
};

const DESKTOP_UPDATE = {
  lastCheckedAt: "2026-07-19T00:00:00.000Z",
  latestVersion: "0.39.0",
  pendingVersion: "0.39.0",
  platform: "macos" as const,
  updateAvailable: true,
  updateDownloaded: true,
  downloadState: "downloaded" as const,
  version: "0.38.0",
};

function updateIssue(
  provider: ProviderCliKey,
  currentVersion: string,
  latestVersion: string,
): ProviderCliIssue {
  const base = makeProviderCliStatus(provider);
  const action = {
    kind: "update" as const,
    label: "Update" as const,
    command: `${base.executableName} update`,
  };
  return {
    provider,
    status: {
      ...base,
      currentVersion,
      latestVersion,
      installAction: action,
      needsUpdate: true,
    },
    action,
    title: `${base.displayName} update available`,
    description: `${currentVersion} -> ${latestVersion}`,
    fingerprint: `${provider}:${currentVersion}:${latestVersion}`,
  };
}

function machineOf({
  host,
  isPrimary = false,
  issues = [],
  statusError = false,
  canRetryDaemonUpdate = false,
  providers = ["codex", "claude-code", "acp-grok"],
}: {
  host: Host;
  isPrimary?: boolean;
  issues?: ProviderCliIssue[];
  statusError?: boolean;
  canRetryDaemonUpdate?: boolean;
  providers?: readonly ProviderCliKey[];
}): UpdateInventoryMachine {
  const statusFor = (provider: ProviderCliKey) =>
    issues.find((issue) => issue.provider === provider)?.status ??
    makeProviderCliStatus(provider);
  const providerStatus: NonNullable<UpdateInventoryMachine["providerStatus"]> =
    {};
  for (const provider of providers)
    providerStatus[provider] = statusFor(provider);
  return {
    host,
    isPrimary,
    providerStatus: host.status === "connected" ? providerStatus : null,
    statusPending: false,
    statusFetching: false,
    statusError,
    issues,
    canRetryDaemonUpdate,
  };
}

function failedProviderMachine(
  hostId: string,
  providers: readonly ProviderCliKey[] = ["codex", "claude-code", "acp-grok"],
): UpdateInventoryMachine {
  return machineOf({
    host: makeHost({ id: hostId, name: "Old Air" }),
    providers,
    issues: [
      updateIssue("codex", "0.157.0", "0.159.3"),
      updateIssue("claude-code", "2.1.282", "2.1.287"),
    ],
  });
}

function failedProviderFailures(
  machine: UpdateInventoryMachine,
): ReadonlyMap<string, ProviderCliInstallFailure> {
  return new Map(
    machine.issues.map((issue, index) => [
      `${machine.host.id}:${issue.provider}`,
      {
        issueFingerprint: issue.fingerprint,
        kind: index === 0 ? "command" : "interrupted",
        logDialogState: {
          displayName: issue.status.displayName,
          log: `$ ${issue.status.executableName} update\n`,
          message:
            index === 0
              ? "Command exited with code 1"
              : "HTTP 504: bb connect: timed out waiting for the tunnel client",
          title: `${issue.status.displayName} update log`,
        },
      },
    ]),
  );
}

function StoryMachineRow({
  machine,
  expanded = false,
  tags = [],
  runningJobKey = null,
  queuedJobKeys = NO_JOBS,
  failuresByJobKey = NO_FAILURES,
}: {
  machine: UpdateInventoryMachine;
  expanded?: boolean;
  tags?: readonly string[];
  runningJobKey?: string | null;
  queuedJobKeys?: ReadonlySet<string>;
  failuresByJobKey?: ReadonlyMap<string, ProviderCliInstallFailure>;
}) {
  return (
    <div className="w-full overflow-hidden rounded-lg border border-border bg-card">
      <MachineUpdateRow
        machine={machine}
        now={STORY_NOW}
        tags={tags}
        expanded={expanded}
        retryUpdatePending={false}
        runningJobKey={runningJobKey}
        queuedJobKeys={queuedJobKeys}
        failuresByJobKey={failuresByJobKey}
        onToggle={noop}
        onStartInstall={noop}
        onRetryDaemonUpdate={noop}
        onRecheckClis={noop}
      />
    </div>
  );
}

function StoryProviderClis({
  machines,
  serverHostId = null,
  localDaemonHostId = null,
  runningJobKey = null,
  queuedJobKeys = NO_JOBS,
  failuresByJobKey = NO_FAILURES,
}: {
  machines: readonly UpdateInventoryMachine[];
  serverHostId?: string | null;
  localDaemonHostId?: string | null;
  runningJobKey?: string | null;
  queuedJobKeys?: ReadonlySet<string>;
  failuresByJobKey?: ReadonlyMap<string, ProviderCliInstallFailure>;
}) {
  return (
    <ProviderCliUpdatesSection
      machines={machines}
      machinesLoading={false}
      settled
      now={STORY_NOW}
      localDaemonHostId={localDaemonHostId}
      serverHostId={serverHostId}
      retryPendingHostId={null}
      runningJobKey={runningJobKey}
      queuedJobKeys={queuedJobKeys}
      failuresByJobKey={failuresByJobKey}
      onStartInstall={noop}
      onRetryDaemonUpdate={noop}
      onRetryAllDaemonUpdates={noop}
      onRecheckClis={noop}
    />
  );
}

function manualUpdateIssue(
  provider: ProviderCliKey,
  currentVersion: string,
  latestVersion: string,
): ProviderCliIssue {
  const status = makeProviderCliStatus(provider, {
    currentVersion,
    latestVersion,
    installAction: null,
    needsUpdate: true,
  });
  return {
    provider,
    status,
    action: null,
    title: `${status.displayName} update available`,
    description: `${currentVersion} -> ${latestVersion}`,
    fingerprint: `${provider}:${currentVersion}:${latestVersion}:manual`,
  };
}

export function RowVariations() {
  const providerUpdate = machineOf({
    host: makeHost({ id: "state-provider-update", name: "workstation" }),
    providers: ["codex"],
    issues: [updateIssue("codex", "0.145.0", "0.146.0")],
  });
  const providerInstalling = machineOf({
    host: makeHost({ id: "state-provider-installing", name: "studio-mac" }),
    providers: ["codex", "claude-code"],
    issues: [
      updateIssue("codex", "0.145.0", "0.146.0"),
      updateIssue("claude-code", "2.0.1", "2.1.0"),
    ],
  });
  const providerFailed = failedProviderMachine("state-provider-failed", [
    "codex",
  ]);
  const providerManual = machineOf({
    host: makeHost({ id: "state-provider-manual", name: "homelab" }),
    providers: ["codex"],
    issues: [manualUpdateIssue("codex", "0.145.0", "0.146.0")],
  });
  const daemonUpdating = machineOf({
    host: makeHost({
      id: "state-daemon-updating",
      name: "studio-mac",
      status: "disconnected",
      lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      updatedAt: STORY_NOW - 30_000,
    }),
    canRetryDaemonUpdate: true,
  });
  const daemonStalled = machineOf({
    host: makeHost({
      id: "state-daemon-stalled",
      name: "ci-runner-3",
      status: "disconnected",
      lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      updatedAt: STORY_NOW - 6 * 60_000,
    }),
    canRetryDaemonUpdate: true,
  });
  const daemonOffline = machineOf({
    host: makeHost({
      id: "state-daemon-offline",
      name: "old-laptop",
      status: "disconnected",
    }),
  });
  const providerCheckFailed = machineOf({
    host: makeHost({ id: "state-provider-check", name: "workstation" }),
    statusError: true,
  });

  return (
    <>
      <StoryCard className="max-w-5xl" labelWidth="240px">
        <h2 className="px-4 py-3 text-sm font-semibold">Server and desktop</h2>
        <StoryRow
          label="Up to date"
          hint="Nothing to do. The settled state stays visually quiet; Changelog opens the installed version's changes below the row."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                desktopInfo={null}
                isDesktop={false}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                releaseNotes={storyReleaseNotes(NPM_VERSION.currentVersion)}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Checking"
          hint="The app version check is still in progress."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={null}
                isDesktop={false}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Update available"
          hint="A web install cannot replace itself, so its action copies the upgrade command. Changelog opens the new version's changes below the row."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  latestVersion: "0.48.0",
                  updateAvailable: true,
                }}
                desktopInfo={null}
                isDesktop={false}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                releaseNotes={storyReleaseNotes("0.48.0", true)}
              />
              <ReleaseNotesPanel
                id="story-release-notes-0.48.0"
                version="0.48.0"
                sourceUpdate={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="In-app update available"
          hint="bb runs under the update shim, so it can download the update and restart itself."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={IN_APP_UPDATE}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
                releaseNotes={storyReleaseNotes("0.39.0")}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="In-app update downloading"
          hint="The launcher is installing the new version while bb keeps running."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  activity: {
                    output: [],
                    phase: "preparing",
                    startedAt: "2026-09-23T00:00:00.000Z",
                    step: "Downloading bb-app 0.39.0",
                    targetVersion: "0.39.0",
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="In-app update while threads run"
          hint="Update asks before interrupting running threads. With automatic updates on, the update waits for them instead."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={{ ...IN_APP_UPDATE, runningThreadCount: 2 }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="In-app update waiting for threads"
          hint="Automatic updates found this version; the server starts it once no thread has run for 15 minutes. Skip this version keeps it from installing until a newer one appears."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  runningThreadCount: 2,
                  scheduled: {
                    requestedAt: "2026-10-23T00:00:00.000Z",
                    requiredIdleMs: 15 * 60_000,
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onCancelScheduledAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="In-app update waiting for idle time"
          hint="Every thread has finished; the automatic update still waits until no thread has run for 15 minutes, so bb does not restart between turns."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  runningThreadCount: 0,
                  scheduled: {
                    requestedAt: "2026-10-23T00:00:00.000Z",
                    requiredIdleMs: 15 * 60_000,
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onCancelScheduledAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Requested update waiting for threads"
          hint="bb updates app apply --when-idle asked for this update; the server starts it a few seconds after the running threads finish."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  runningThreadCount: 2,
                  scheduled: {
                    requestedAt: "2026-10-23T00:00:00.000Z",
                    requiredIdleMs: 5_000,
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onCancelScheduledAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="In-app update failed"
          hint="The download failed, bb kept running the current version, and the row keeps the details until dismissed."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={NPM_VERSION}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  lastResult: {
                    acknowledged: false,
                    finishedAt: "2026-09-23T00:00:00.000Z",
                    from: { commit: null, version: "0.38.0" },
                    id: "update-1",
                    logTail: ["npm error code E404"],
                    message: "npm install failed",
                    outcome: "failed",
                    phase: "install",
                    to: { commit: null, version: "0.39.0" },
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — manual Git updates"
          hint="Runs from a checkout without an update shim. No comparison with npm or origin/main has been made."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                desktopInfo={null}
                isDesktop={false}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — revision unavailable"
          hint="A source tree with no detected Git revision shows its declared build version without claiming freshness."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: null,
                  latestVersion: null,
                }}
                desktopInfo={null}
                isDesktop={false}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Release check unavailable"
          hint="The npm lookup failed. Retry forces another lookup without upgrading the app."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{ ...NPM_VERSION, latestVersion: null }}
                desktopInfo={null}
                isDesktop={false}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onRetryAppCheck={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — up to date"
          hint="The managed checkout has successfully checked origin/main and has no incoming commits."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: null,
                  blocked: null,
                  current: { commit: "a".repeat(40), version: "0.38.0" },
                  support: { kind: "supported", mode: "source" },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — check unavailable"
          hint="The managed checkout could not fetch origin/main."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: null,
                  blocked: {
                    reason: "fetch-failed",
                    message: "Could not fetch origin/main.",
                  },
                  current: { commit: "a".repeat(40), version: "0.38.0" },
                  support: { kind: "supported", mode: "source" },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — branch blocked"
          hint="This branch cannot use automatic updates; no incoming update is shown."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: null,
                  blocked: {
                    reason: "not-on-main",
                    message:
                      "The checkout is on feature. Only main can be updated from the app.",
                  },
                  current: { commit: "a".repeat(40), version: "0.38.0" },
                  support: { kind: "supported", mode: "source" },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout update available"
          hint="A clean pnpm start checkout on main shows commits instead of a release version and offers to fast-forward."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  currentCommit: "a".repeat(40),
                  installKind: "source",
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: {
                    behindSince: "2026-11-02T12:00:00.000Z",
                    channel: "main",
                    commit: "76a1ebcaf5c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5",
                    commitCount: 54,
                    subjects: ["Restore closed right-panel tabs"],
                    version: "0.45.0",
                  },
                  current: {
                    commit: "1b973d5584e10963018f4ae7d9c001e8ec09b99b",
                    version: "0.44.0",
                  },
                  support: { kind: "supported", mode: "source" },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — changelog"
          hint="Changelog lists the incoming commits on main and compares the range on GitHub."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={SOURCE_VERSION}
                appUpdate={SOURCE_UPDATE}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
                releaseNotes={storyReleaseNotes("0.48.0", true)}
              />
              <ReleaseNotesPanel
                id="story-release-notes-source"
                version="0.48.0"
                sourceUpdate={{
                  from: SOURCE_FROM_COMMIT,
                  to: SOURCE_TO_COMMIT,
                  commitCount: 41,
                  subjects: SOURCE_INCOMING_SUBJECTS,
                }}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — checking update"
          hint="The launcher rechecks origin/main before accepting the update target. The spinner and step replace the Update button."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: {
                    behindSince: "2026-11-02T12:00:00.000Z",
                    channel: "main",
                    commit: "b".repeat(40),
                    commitCount: 54,
                    subjects: ["Restore closed right-panel tabs"],
                    version: "0.45.0",
                  },
                  current: { commit: "a".repeat(40), version: "0.44.0" },
                  support: { kind: "supported", mode: "source" },
                  activity: {
                    phase: "preparing",
                    startedAt: "2026-09-23T00:00:00.000Z",
                    step: "Checking origin/main",
                    output: [],
                    targetVersion: "0.45.0",
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — ready to restart"
          hint="Validation succeeded. The launcher is waiting for the server to approve the restart."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: {
                    behindSince: "2026-11-02T12:00:00.000Z",
                    channel: "main",
                    commit: "b".repeat(40),
                    commitCount: 54,
                    subjects: ["Restore closed right-panel tabs"],
                    version: "0.45.0",
                  },
                  current: { commit: "a".repeat(40), version: "0.44.0" },
                  support: { kind: "supported", mode: "source" },
                  activity: {
                    phase: "preparing",
                    startedAt: "2026-09-23T00:00:00.000Z",
                    step: "Ready to restart",
                    output: [],
                    targetVersion: "0.45.0",
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout — restarting"
          hint="The last row before shutdown. Git fast-forward, dependency installation, and rebuilding happen while the server is offline; there are no live rows during those steps."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  installKind: "source",
                  currentCommit: "a".repeat(40),
                  latestVersion: null,
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: {
                    behindSince: "2026-11-02T12:00:00.000Z",
                    channel: "main",
                    commit: "b".repeat(40),
                    commitCount: 54,
                    subjects: ["Restore closed right-panel tabs"],
                    version: "0.45.0",
                  },
                  current: { commit: "a".repeat(40), version: "0.44.0" },
                  support: { kind: "supported", mode: "source" },
                  activity: {
                    phase: "restarting",
                    startedAt: "2026-09-23T00:00:00.000Z",
                    targetCommit: "b".repeat(40),
                    targetVersion: "0.45.0",
                  },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Source checkout blocked"
          hint="Incoming commits stay visible, but there is no update button until the working tree is clean."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={{
                  ...NPM_VERSION,
                  currentCommit: "a".repeat(40),
                  installKind: "source",
                }}
                appUpdate={{
                  ...IN_APP_UPDATE,
                  available: {
                    behindSince: "2026-11-02T12:00:00.000Z",
                    channel: "main",
                    commit: "4f1c2e9a7b0d3c5e8f1a2b3c4d5e6f7a8b9c0d1e",
                    commitCount: 12,
                    subjects: ["Fix sidebar flicker"],
                    version: "0.38.0",
                  },
                  blocked: {
                    message:
                      "The working tree has uncommitted changes. Commit or stash them to update from the app.",
                    reason: "uncommitted-changes",
                  },
                  current: {
                    commit: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b",
                    version: "0.38.0",
                  },
                  support: { kind: "supported", mode: "source" },
                }}
                desktopInfo={null}
                isDesktop={false}
                onApplyAppUpdate={noop}
                onRelaunchDesktop={null}
                onRetryDesktop={null}
                onShowAppUpdateResult={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Downloading"
          hint="The desktop shell is fetching the update automatically."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={{
                  ...DESKTOP_UPDATE,
                  downloadState: "downloading",
                  pendingVersion: null,
                  updateDownloaded: false,
                }}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Desktop — not checked"
          hint="No check has completed yet. Check starts a lookup without claiming the installed version is current."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={{
                  ...DESKTOP_UPDATE,
                  lastCheckedAt: null,
                  latestVersion: null,
                  pendingVersion: null,
                  updateDownloaded: false,
                  updateAvailable: false,
                  downloadState: "idle",
                }}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Desktop — checking release"
          hint="The check is running. The action is disabled until it completes."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={{
                  ...DESKTOP_UPDATE,
                  lastCheckedAt: null,
                  latestVersion: null,
                  pendingVersion: null,
                  updateDownloaded: false,
                  updateAvailable: false,
                  downloadState: "idle",
                }}
                isDesktop
                isChecking
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Desktop — release check unavailable"
          hint="A check completed without establishing the latest release. The installed version stays visible with an explanation and Retry."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={{
                  ...DESKTOP_UPDATE,
                  latestVersion: null,
                  pendingVersion: null,
                  updateDownloaded: false,
                  updateAvailable: false,
                  downloadState: "idle",
                }}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Downloaded — relaunch"
          hint="The update is ready and needs one explicit relaunch."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={DESKTOP_UPDATE}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>

        <StoryRow
          label="Download failed"
          hint="The red caption states the failure; the neutral Retry button is the recovery."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                systemVersion={undefined}
                desktopInfo={{
                  ...DESKTOP_UPDATE,
                  downloadState: "failed",
                  pendingVersion: null,
                  updateDownloaded: false,
                }}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>
      </StoryCard>
      <StoryCard className="max-w-5xl" labelWidth="240px">
        <h2 className="px-4 py-3 text-sm font-semibold">Machine rows</h2>
        <StoryRow
          label="Updates available"
          hint="One line per machine: the face pile shows which provider CLIs are behind."
        >
          <StoryMachineRow machine={providerUpdate} tags={["Server"]} />
        </StoryRow>

        <StoryRow
          label="Expanded"
          hint="Each installed CLI with its versions and the updater bb will run."
        >
          <StoryMachineRow machine={providerUpdate} expanded />
        </StoryRow>

        <StoryRow
          label="Installing"
          hint="The running CLI spins in the pile; queued ones wait."
        >
          <StoryMachineRow
            machine={providerInstalling}
            expanded
            runningJobKey={`${providerInstalling.host.id}:codex`}
            queuedJobKeys={
              new Set([`${providerInstalling.host.id}:claude-code`])
            }
          />
        </StoryRow>

        <StoryRow
          label="Update failed"
          hint="The row names the failure and retries; the expanded row opens the log."
        >
          <StoryMachineRow
            machine={providerFailed}
            expanded
            failuresByJobKey={failedProviderFailures(providerFailed)}
          />
        </StoryRow>

        <StoryRow
          label="Update in terminal"
          hint="bb cannot run this update, so the avatar is dashed and Update all skips it."
        >
          <StoryMachineRow machine={providerManual} expanded />
        </StoryRow>

        <StoryRow
          label="Status check failed"
          hint="The provider CLI check failed and can be retried."
        >
          <StoryMachineRow machine={providerCheckFailed} />
        </StoryRow>

        <StoryRow
          label="Machine updating bb"
          hint="The enrolled daemon is applying its required update automatically."
        >
          <StoryMachineRow machine={daemonUpdating} />
        </StoryRow>

        <StoryRow
          label="Machine update stalled"
          hint="The daemon update did not finish and can be retried."
        >
          <StoryMachineRow machine={daemonStalled} />
        </StoryRow>

        <StoryRow
          label="Machine offline"
          hint="Shown only after Show all; bb cannot currently reach this machine."
        >
          <StoryMachineRow machine={daemonOffline} />
        </StoryRow>
      </StoryCard>
    </>
  );
}

export function SectionVariations() {
  const current = machineOf({
    host: makeHost({ id: "section-current", name: "workstation" }),
    isPrimary: true,
  });
  const workstation = machineOf({
    host: makeHost({ id: "section-workstation", name: "workstation" }),
    isPrimary: true,
    issues: [
      updateIssue("codex", "0.145.0", "0.146.0"),
      updateIssue("acp-grok", "0.48.0", "0.49.0"),
    ],
  });
  const studioMac = machineOf({
    host: makeHost({ id: "section-studio", name: "studio-mac" }),
    issues: [
      updateIssue("codex", "0.145.0", "0.146.0"),
      updateIssue("claude-code", "2.0.1", "2.1.0"),
    ],
  });
  const homelab = machineOf({
    host: makeHost({ id: "section-homelab", name: "homelab" }),
    issues: [
      updateIssue("codex", "0.145.0", "0.146.0"),
      manualUpdateIssue("claude-code", "2.0.1", "2.1.0"),
    ],
  });
  const offline = machineOf({
    host: makeHost({
      id: "section-offline",
      name: "old-laptop",
      status: "disconnected",
    }),
  });
  const stalled = machineOf({
    host: makeHost({
      id: "section-stalled",
      name: "ci-runner-3",
      status: "disconnected",
      lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      updatedAt: STORY_NOW - 6 * 60_000,
    }),
    canRetryDaemonUpdate: true,
  });
  const failed = failedProviderMachine("section-failed");
  const serverRow = (
    <BbAppUpdateRows
      systemVersion={NPM_VERSION}
      desktopInfo={null}
      isDesktop={false}
      onRelaunchDesktop={null}
      onRetryDesktop={null}
    />
  );
  const serverUpdateRow = (
    <BbAppUpdateRows
      systemVersion={NPM_VERSION}
      appUpdate={IN_APP_UPDATE}
      desktopInfo={null}
      isDesktop={false}
      onApplyAppUpdate={noop}
      onRelaunchDesktop={null}
      onRetryDesktop={null}
      onShowAppUpdateResult={noop}
    />
  );
  const desktopRow = (
    <BbAppUpdateRows
      name="Desktop"
      systemVersion={undefined}
      desktopInfo={DESKTOP_UPDATE}
      isDesktop
      onRelaunchDesktop={noop}
      onRetryDesktop={noop}
    />
  );

  return (
    <StoryCard className="max-w-6xl" labelWidth="240px">
      <StoryRow
        label="Everything current"
        hint="One Server row and one quiet line for the fleet."
      >
        <div className="w-full space-y-6">
          <BbUpdatesCard>{serverRow}</BbUpdatesCard>
          <StoryProviderClis machines={[current, offline]} />
        </div>
      </StoryRow>
      <StoryRow
        label="Single machine — updates available"
        hint="Update all sits beside the Provider CLIs heading."
      >
        <div className="w-full space-y-6">
          <BbUpdatesCard>{serverRow}</BbUpdatesCard>
          <StoryProviderClis
            machines={[workstation]}
            serverHostId={workstation.host.id}
          />
        </div>
      </StoryRow>
      <StoryRow
        label="Multiple machines"
        hint="Server and desktop updates, provider updates, a manual update, a failed install, and a stalled daemon; quiet machines fold into the footer."
      >
        <div className="w-full space-y-6">
          <BbUpdatesCard>
            {serverUpdateRow}
            {desktopRow}
          </BbUpdatesCard>
          <StoryProviderClis
            machines={[
              workstation,
              studioMac,
              homelab,
              failed,
              stalled,
              current,
              offline,
            ]}
            serverHostId={workstation.host.id}
            localDaemonHostId={studioMac.host.id}
            failuresByJobKey={failedProviderFailures(failed)}
          />
        </div>
      </StoryRow>
      <StoryRow
        label="Updating"
        hint="Update all gives way to progress while the queue drains."
      >
        <div className="w-full space-y-6">
          <BbUpdatesCard>{serverRow}</BbUpdatesCard>
          <StoryProviderClis
            machines={[workstation, studioMac]}
            runningJobKey={`${workstation.host.id}:codex`}
            queuedJobKeys={
              new Set([
                `${workstation.host.id}:acp-grok`,
                `${studioMac.host.id}:codex`,
                `${studioMac.host.id}:claude-code`,
              ])
            }
          />
        </div>
      </StoryRow>
    </StoryCard>
  );
}

const STORY_PLUGINS = buildUpdateInventoryPlugins([
  makePluginShellSummary({
    id: "github-pr-status",
    name: "GitHub PR Status",
    icon: "GitPullRequest",
    source: "npm:@acme/github-pr-status@^1.2.0",
    version: "1.2.0",
    updateState: {
      outcome: "update-available",
      availableVersion: "1.4.1",
      availableLabel: "1.4.1",
    },
  }),
  makePluginShellSummary({
    id: "linear",
    name: "Linear",
    icon: "Zap",
    source: "git:github.com/acme/linear@^0.8.0",
    version: "0.8.2",
    updateState: {
      outcome: "update-available",
      availableVersion: "0.9.0",
      availableLabel: "0.9.0",
      lastFailure: {
        version: "0.9.0",
        label: "0.9.0",
        at: STORY_NOW,
        detail: "activation failed: settings schema rejected stored values",
      },
    },
  }),
  makePluginShellSummary({
    id: "notes",
    name: "Notes",
    icon: "File",
    source: "npm:@acme/notes@^2.0.0",
    version: "2.3.0",
    updateState: {
      outcome: "incompatible",
      blockedVersion: "3.0.0",
      blockedLabel: "3.0.0",
      blockedReasons: ["engines.bb requires >=0.40.0 (running 0.38.0)"],
    },
  }),
  makePluginShellSummary({
    id: "pinned",
    name: "Pinned",
    source: "npm:@acme/pinned@1.0.0",
    updateState: { outcome: "pinned" },
  }),
]);

export function PluginSectionVariations() {
  return (
    <StoryCard className="max-w-5xl" labelWidth="240px">
      <h2 className="px-4 py-3 text-sm font-semibold">Plugins</h2>
      <StoryRow
        label="Updates"
        hint="Update, a failed update with Retry, and an engines-blocked candidate."
      >
        <div className="w-full">
          <PluginUpdatesSection
            plugins={STORY_PLUGINS}
            updatingPluginIds={NO_JOBS}
            checking={false}
            onStartUpdates={noop}
          />
        </div>
      </StoryRow>
      <StoryRow
        label="Updating"
        hint="Update all gives way to progress while the queue drains."
      >
        <div className="w-full">
          <PluginUpdatesSection
            plugins={STORY_PLUGINS}
            updatingPluginIds={new Set(["github-pr-status", "linear"])}
            checking={false}
            onStartUpdates={noop}
          />
        </div>
      </StoryRow>
      <StoryRow label="Quiet" hint="Every tracking plugin is current.">
        <div className="w-full">
          <PluginUpdatesSection
            plugins={{ trackedCount: 6, items: [] }}
            updatingPluginIds={NO_JOBS}
            checking={false}
            onStartUpdates={noop}
          />
        </div>
      </StoryRow>
      <StoryRow label="Checking" hint="The page-load check is running.">
        <div className="w-full">
          <PluginUpdatesSection
            plugins={{ trackedCount: 6, items: [] }}
            updatingPluginIds={NO_JOBS}
            checking
            onStartUpdates={noop}
          />
        </div>
      </StoryRow>
    </StoryCard>
  );
}

export function PreferenceSectionVariations() {
  return (
    <StoryCard className="max-w-5xl" labelWidth="240px">
      <h2 className="px-4 py-3 text-sm font-semibold">Update preferences</h2>
      <StoryRow
        label="Self-updating bb"
        hint="Automatic restarts on, provider CLI updates left out of the sidebar."
      >
        <div className="w-full">
          <UpdatePreferencesSection
            autoAppUpdate={{
              label: "Restart and update bb automatically",
              checked: true,
              onCheckedChange: noop,
            }}
            showProviderCliUpdates={false}
            onShowProviderCliUpdatesChange={noop}
          />
        </div>
      </StoryRow>
      <StoryRow
        label="bb cannot update itself"
        hint="Development and unsupported installs hide the automatic restart switch."
      >
        <div className="w-full">
          <UpdatePreferencesSection
            autoAppUpdate={null}
            showProviderCliUpdates
            onShowProviderCliUpdatesChange={noop}
          />
        </div>
      </StoryRow>
    </StoryCard>
  );
}

const DESKTOP_CURRENT = {
  ...DESKTOP_UPDATE,
  latestVersion: "0.38.0",
  pendingVersion: null,
  updateAvailable: false,
  updateDownloaded: false,
  downloadState: "idle" as const,
};

const IOS_INSTALL: MobileAppInstall = {
  platform: "ios",
  label: "0.38.0",
  androidVersionCode: null,
  downloadUrl: "https://testflight.apple.com/join/T9MayTMb",
  updateNeeded: false,
};

const ANDROID_INSTALL: MobileAppInstall = {
  platform: "android",
  label: "0.38.0 (build 400)",
  androidVersionCode: 400,
  downloadUrl: "https://example.test/bb-android.apk",
  updateNeeded: false,
};

const ANDROID_RELEASE = {
  version: "0.39.0",
  versionCode: 412,
  size: 80 * 1024 * 1024,
  sha256: "a".repeat(64),
  updatedAt: "2026-12-07T03:00:00.000Z",
};

function StoryServerRow() {
  return (
    <BbAppUpdateRows
      systemVersion={NPM_VERSION}
      desktopInfo={null}
      isDesktop={false}
      onRelaunchDesktop={null}
      onRetryDesktop={null}
    />
  );
}

function StoryMobileCard({
  install,
  androidRelease = null,
  checkingAndroidRelease = false,
}: {
  install: MobileAppInstall;
  androidRelease?: typeof ANDROID_RELEASE | null;
  checkingAndroidRelease?: boolean;
}) {
  return (
    <BbUpdatesCard>
      <StoryServerRow />
      <MobileAppUpdateRow
        install={install}
        androidRelease={androidRelease}
        checkingAndroidRelease={checkingAndroidRelease}
      />
    </BbUpdatesCard>
  );
}

export function BbCardVariations() {
  return (
    <>
      <StoryCard className="max-w-5xl" labelWidth="240px">
        <h2 className="px-4 py-3 text-sm font-semibold">Which rows appear</h2>
        <StoryRow
          label="Browser tab"
          hint="Any browser, including bb connect. Only the server can be updated from here."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <StoryServerRow />
            </BbUpdatesCard>
          </div>
        </StoryRow>
        <StoryRow
          label="Desktop app running the server"
          hint="The desktop app and the server are one install, so one Server row shows the desktop version."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                name="Server"
                systemVersion={undefined}
                desktopInfo={DESKTOP_CURRENT}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
            </BbUpdatesCard>
          </div>
        </StoryRow>
        <StoryRow
          label="Desktop app on another server, desktop current"
          hint="The Desktop row stays hidden until the desktop app needs attention."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <StoryServerRow />
            </BbUpdatesCard>
          </div>
        </StoryRow>
        <StoryRow
          label="Desktop app on another server, desktop needs attention"
          hint="A Desktop row joins above the Server row."
        >
          <div className="w-full">
            <BbUpdatesCard>
              <BbAppUpdateRows
                name="Desktop"
                systemVersion={undefined}
                desktopInfo={DESKTOP_UPDATE}
                isDesktop
                onRelaunchDesktop={noop}
                onRetryDesktop={noop}
              />
              <StoryServerRow />
            </BbUpdatesCard>
          </div>
        </StoryRow>
        <StoryRow
          label="Phone app"
          hint="A Mobile row joins below the Server row."
        >
          <div className="w-full">
            <StoryMobileCard install={IOS_INSTALL} />
          </div>
        </StoryRow>
      </StoryCard>
      <StoryCard className="max-w-5xl" labelWidth="240px">
        <h2 className="px-4 py-3 text-sm font-semibold">Mobile row</h2>
        <StoryRow label="iOS — current">
          <div className="w-full">
            <StoryMobileCard install={IOS_INSTALL} />
          </div>
        </StoryRow>
        <StoryRow label="iOS — update required">
          <div className="w-full">
            <StoryMobileCard install={{ ...IOS_INSTALL, updateNeeded: true }} />
          </div>
        </StoryRow>
        <StoryRow label="Android — up to date">
          <div className="w-full">
            <StoryMobileCard
              install={{ ...ANDROID_INSTALL, androidVersionCode: 412 }}
              androidRelease={ANDROID_RELEASE}
            />
          </div>
        </StoryRow>
        <StoryRow label="Android — newer build">
          <div className="w-full">
            <StoryMobileCard
              install={ANDROID_INSTALL}
              androidRelease={ANDROID_RELEASE}
            />
          </div>
        </StoryRow>
        <StoryRow label="Android — checking">
          <div className="w-full">
            <StoryMobileCard install={ANDROID_INSTALL} checkingAndroidRelease />
          </div>
        </StoryRow>
        <StoryRow label="Android — latest unknown">
          <div className="w-full">
            <StoryMobileCard install={ANDROID_INSTALL} />
          </div>
        </StoryRow>
        <StoryRow label="Android — update required">
          <div className="w-full">
            <StoryMobileCard
              install={{ ...ANDROID_INSTALL, updateNeeded: true }}
              androidRelease={ANDROID_RELEASE}
            />
          </div>
        </StoryRow>
      </StoryCard>
    </>
  );
}

function StoryInAppServerRow({
  activity = { phase: "idle" },
}: {
  activity?: SystemAppUpdateStatus["activity"];
}) {
  return (
    <BbAppUpdateRows
      systemVersion={NPM_VERSION}
      appUpdate={{ ...IN_APP_UPDATE, activity }}
      desktopInfo={null}
      isDesktop={false}
      onApplyAppUpdate={noop}
      onRelaunchDesktop={null}
      onRetryDesktop={null}
      onShowAppUpdateResult={noop}
      releaseNotes={storyReleaseNotes("0.39.0")}
    />
  );
}

function PhoneVariation({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

export function PhoneServerUpdates() {
  return (
    <div className="mx-auto w-full max-w-[390px] space-y-8 p-4">
      <PhoneVariation label="Server can update itself, phone app current (iOS)">
        <BbUpdatesCard>
          <StoryInAppServerRow />
          <MobileAppUpdateRow
            install={IOS_INSTALL}
            androidRelease={null}
            checkingAndroidRelease={false}
          />
        </BbUpdatesCard>
      </PhoneVariation>
      <PhoneVariation label="Server can update itself, newer Android build">
        <BbUpdatesCard>
          <StoryInAppServerRow />
          <MobileAppUpdateRow
            install={ANDROID_INSTALL}
            androidRelease={ANDROID_RELEASE}
            checkingAndroidRelease={false}
          />
        </BbUpdatesCard>
      </PhoneVariation>
      <PhoneVariation label="Server can update itself, phone app update required">
        <BbUpdatesCard>
          <StoryInAppServerRow />
          <MobileAppUpdateRow
            install={{ ...IOS_INSTALL, updateNeeded: true }}
            androidRelease={null}
            checkingAndroidRelease={false}
          />
        </BbUpdatesCard>
      </PhoneVariation>
      <PhoneVariation label="Source checkout waiting for idle threads">
        <BbUpdatesCard>
          <BbAppUpdateRows
            systemVersion={SOURCE_VERSION}
            appUpdate={{
              ...SOURCE_UPDATE,
              autoUpdate: true,
              runningThreadCount: 20,
              scheduled: {
                requestedAt: "2026-11-02T12:00:00.000Z",
                requiredIdleMs: 15 * 60_000,
              },
            }}
            desktopInfo={null}
            isDesktop={false}
            onApplyAppUpdate={noop}
            onCancelScheduledAppUpdate={noop}
            onRelaunchDesktop={null}
            onRetryDesktop={null}
            releaseNotes={storyReleaseNotes("0.48.0")}
          />
        </BbUpdatesCard>
      </PhoneVariation>
      <PhoneVariation label="Server updating">
        <BbUpdatesCard>
          <StoryInAppServerRow
            activity={{
              output: [],
              phase: "preparing",
              startedAt: "2026-09-23T00:00:00.000Z",
              step: "Downloading bb-app 0.39.0",
              targetVersion: "0.39.0",
            }}
          />
          <MobileAppUpdateRow
            install={IOS_INSTALL}
            androidRelease={null}
            checkingAndroidRelease={false}
          />
        </BbUpdatesCard>
      </PhoneVariation>
      <PhoneVariation label="Server installed with npm (manual update)">
        <BbUpdatesCard>
          <BbAppUpdateRows
            systemVersion={{
              ...NPM_VERSION,
              latestVersion: "0.39.0",
              updateAvailable: true,
            }}
            desktopInfo={null}
            isDesktop={false}
            onRelaunchDesktop={null}
            onRetryDesktop={null}
            releaseNotes={storyReleaseNotes("0.39.0")}
          />
          <MobileAppUpdateRow
            install={IOS_INSTALL}
            androidRelease={null}
            checkingAndroidRelease={false}
          />
        </BbUpdatesCard>
      </PhoneVariation>
    </div>
  );
}
