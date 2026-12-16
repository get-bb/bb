const browsers = "bb.sdk.experimental_desktopBrowsers";
const access = "bb.sdk.experimental_access";
const move = "bb.sdk.experimental_server";
const hosts = "bb.sdk.hosts";
const plugins = "bb.sdk.plugins";
const system = "bb.sdk.system";
const preview = "packages/plugin-sdk/src/testing/__tests__/";
const server = "apps/server/test/";
const decisions = "docs/plugin-sdk-framework/decisions.md";
const design = "docs/plugin-sdk-framework/design.md";
const policies = [
  [
    "projection",
    "Review a thread-scoped listing and subscription that do not disclose unrelated tabs or retain a callback after withdrawal.",
    "packages/sdk/test/desktop-browsers.test.ts",
    browsers,
    ["listInstances", "listTabs", "subscribe"],
  ],
  [
    "operator",
    "Tab changes, capture and interactive control require an explicit user-visible desktop owner and a cleanup contract. Do not attach them to a thread reader.",
    server + "desktop-browsers.test.ts",
    browsers,
    [
      "acquireControl",
      "releaseControl",
      "openConnection",
      "captureTab",
      "closeTab",
      "createTab",
      "revealTab",
    ],
  ],
  [
    "kernel",
    "Profile transfer is a native user operation. Do not make profile data available to a general plugin contract.",
    server + "desktop-browsers.test.ts",
    browsers,
    ["listImportSources", "importCookies"],
  ],
  [
    "scoped",
    "Review access providers with Connect and Tailscale. Scope rechecks to a live registration and keep access recovery available when the graph is stopped.",
    "plugins/connect/src/server-access.test.ts",
    "bb.experimental_serverAccess",
    ["register", "recheck"],
  ],
  [
    "scoped",
    "The legacy read crosses provider boundaries. Review an owned resource projection before migrating allocation reconciliation.",
    server + "services/machines/runtime-enrollments.test.ts",
    "bb.experimental_machines",
    ["getResource"],
    "available",
  ],
  [
    "operator",
    "Reloading managed configuration can change the app URL. Keep existing recovery and invalid-file behavior under the operator.",
    server + "system/bb-app-managed-config.test.ts",
    system,
    ["reloadConfig"],
    "available",
  ],
  [
    "operator",
    "A full settings replacement can change local network access, telemetry consent and machine policy. Review narrower preference edits instead.",
    server + "system/general-settings.test.ts",
    system,
    ["updateGeneralSettings"],
    "available",
  ],
  [
    "operator",
    "Experiment changes may reconfigure active plugins and server routes. Do not grant them to layout or health readers.",
    "apps/server/src/routes/system.ts",
    system,
    ["updateExperiments"],
    "available",
  ],
  [
    "scoped",
    "The server root holds other plugins' state. Use the installed caller's own files directory; review remaining root consumers individually.",
    server + "services/plugins/plugin-sdk.test.ts",
    "bb.server",
    ["experimental_dataDir"],
    "available",
    "property",
  ],
  [
    "operator",
    "Whole-thread files can read and restore other plugins' metadata, history and attachments. Review operator-mediated backup and restore separately from reading a thread or editing the caller's own metadata.",
    server + "threads/thread-files.test.ts",
    "bb.sdk.threads",
    ["experimental_export", "experimental_import"],
    "available",
  ],
  [
    "kernel",
    "Keep sign-in and pairing available without plugins. No client identity or session management through a product contract.",
    design,
    access,
    [
      "createPairing",
      "listCredentials",
      "pairDevice",
      "redeemPairing",
      "revokeCredential",
      "session",
      "setRequireSignIn",
      "signOut",
    ],
  ],
  [
    "kernel",
    "Server migration and recovery must work even when installed code cannot start.",
    server + "server-move/routes.test.ts",
    move,
    [
      "cancelMove",
      "checkMove",
      "export",
      "moveStatus",
      "retrySweepFailures",
      "startMove",
      "sweepFailures",
    ],
  ],
  [
    "kernel",
    "Leave old-copy cleanup with server migration, not the machine lifecycle API.",
    server + "server-move/retire.test.ts",
    hosts,
    ["experimental_deleteOldServerCopy"],
    "not-applicable",
  ],
  [
    "legacy",
    "The original SDK already deprecates join codes. Keep binary support without adding a new join-code service.",
    "packages/sdk/src/areas/hosts.ts",
    hosts,
    ["createJoinCode"],
    "not-applicable",
  ],
  [
    "operator",
    "Reconnection prepares new enrollment commands. Keep it separate from provider power state or daemon updates; review with the account owner.",
    server + "public/public-host-management.test.ts",
    hosts,
    ["experimental_reconnect"],
    "available",
  ],
  [
    "operator",
    "Enabling one provider can reactivate its disabled plugin. Review with the operator controls for plugin activation rather than granting that to catalog readers.",
    server + "system/provider-management.test.ts",
    "bb.sdk.providers",
    ["setEnabled"],
    "available",
  ],
  [
    "operator",
    "Review enrollment separately from listing hosts. Preserve the old preview binding; do not add setup authority to every host consumer.",
    preview + "next-resources.test.ts",
    hosts,
    ["experimental_getEnrollmentCommand"],
    "available",
  ],
  [
    "kernel",
    "Recovery controls and cache repair must outlive a failed plugin graph.",
    server + "services/plugins/plugin-safe-mode.test.ts",
    plugins,
    [
      "experimental_getSafeMode",
      "experimental_setSafeMode",
      "experimental_pruneCache",
    ],
  ],
  [
    "operator",
    "Keep install, update and activation under operator control. A plugin must not need manager authority to consume a dependency.",
    design,
    plugins,
    [
      "applyUpdate",
      "checkUpdates",
      "disable",
      "enable",
      "experimental_startUpdate",
      "install",
      "installJobs.cancel",
      "reload",
      "remove",
      "startInstall",
    ],
  ],
  [
    "projection",
    "Consider a filtered progress view. Review path, source and error disclosure before exposing other installations or jobs.",
    server + "services/plugins/plugin-install-jobs.test.ts",
    plugins,
    [
      "experimental_updateJobs.get",
      "experimental_updateJobs.list",
      "installJobs.get",
      "installJobs.list",
      "list",
      "listUpdateResults",
      "getSource",
    ],
  ],
  [
    "operator",
    "Adding a marketplace or starting a catalog install changes the trusted source set or installed code.",
    server + "services/plugin-catalog/third-party-marketplaces.test.ts",
    plugins,
    [
      "catalog.install",
      "catalog.startInstall",
      "marketplaces.add",
      "marketplaces.refresh",
      "marketplaces.remove",
      "marketplaces.setEnabled",
    ],
  ],
  [
    "projection",
    "Decide whether authors need public catalog summaries. Separate search from source access and install planning.",
    server + "services/plugin-catalog/plugin-catalog-routes.test.ts",
    plugins,
    [
      "catalog.installPlan",
      "catalog.search",
      "catalog.status",
      "marketplaces.list",
    ],
  ],
  [
    "scoped",
    "Use the entry's own settings and live changes. Review cross-installation configuration separately.",
    server + "services/plugins/plugin-settings-storage.test.ts",
    plugins,
    ["getSettings", "updateSettings"],
  ],
  [
    "kernel",
    "Keep identity issuance out of ordinary dependency injection. Use host-derived caller identity.",
    design,
    plugins,
    ["token"],
  ],
  ...[system, "bb.sdk.projects"].map((prefix) => [
    "scoped",
    "Keep explicit environment management separate from product reads. Review project and machine authority without widening either preview grant.",
    preview + "next-machine-environment.test.ts",
    prefix,
    [
      "machineEnvironment",
      "setMachineEnvironmentVariable",
      "replaceMachineEnvironment",
      "deleteMachineEnvironmentVariable",
    ],
    "available",
  ]),
  [
    "internal",
    "Do not turn private product telemetry into an author event channel.",
    "packages/plugin-sdk/scripts/parity-decisions.json",
    system,
    ["experimental_recordTelemetryEvent"],
    "not-applicable",
  ],
  [
    "legacy",
    "Use required settings and setup UI. Keep V1 reporting for flows that cannot be expressed that way.",
    decisions,
    "bb.status",
    ["needsConfiguration"],
  ],
  [
    "legacy",
    "Refresh owned state keys. No global flush or broadcast invalidation API.",
    decisions,
    "bb.rpc",
    ["experimental_invalidateAll"],
    "not-applicable",
  ],
  [
    "scoped",
    "Review the built-in experiment allowlist and reload dependency before generalizing feature reads.",
    server + "providers/bb-harness-experiment.test.ts",
    "bb",
    ["experimental_experiment"],
  ],
  [
    "scoped",
    "Preserve the Connect owner's declarations, withdrawals and per-machine lifetime. Review with remote access, not a blanket Hosts grant.",
    "plugins/connect/src/shares.ts",
    "bb.hosts",
    ["declareSharedPorts", "ensureSharedPortTunnel"],
  ],
  [
    "internal",
    "Review Connect routing with the trusted host. Keep transport metadata separate from normal server addresses.",
    "plugins/connect/src/plugin.ts",
    "bb.server.experimental_tunnelMarker",
    ["header", "value"],
    "unmapped",
    "property",
  ],
];

export function attachReviews(paths, issues, exists) {
  const pending = new Map();
  for (const [
    proposal,
    reason,
    reference,
    prefix,
    names,
    preview = "unmapped",
    kind = "method",
  ] of policies) {
    if (!exists(reference))
      issues.push("Missing review reference: " + reference);
    for (const suffix of names) {
      const key = kind + " " + prefix + "." + suffix;
      if (pending.has(key)) issues.push("Duplicate service review: " + key);
      pending.set(key, { proposal, reason, reference, preview });
    }
  }
  for (const path of paths) {
    if (path.kind !== "review") continue;
    const policy = pending.get(path.key);
    if (!policy) {
      issues.push("Unclassified service review: " + path.key);
      continue;
    }
    pending.delete(path.key);
    const { preview, ...review } = policy;
    if (path.preview !== preview)
      issues.push("Review compatibility changed: " + path.key);
    path.review = review;
  }
  for (const key of pending.keys()) issues.push("Stale service review: " + key);
}
