const limits = [
  [
    "Only placement IDs, shortcut context and availability are projected; the browser SDK and generic action context remain on V1.",
    "app.commands.register",
    "app.slots.commandPaletteAction",
  ],
  [
    "Focus and insertion last only for the invocation; other composer state and operations remain on V1.",
    "app.composer.experimental_registerCommand",
  ],
  [
    "Only the thread banner is projected. Other customization points, including draft observers and menus, remain on V1.",
    "app.composer.customize",
  ],
  [
    "The selected frame decorates an enabled host editor; full text editing, attachments, history and voice remain with that editor.",
    "app.slots.experimental_composer",
  ],
  [
    "Effects start synchronously after commit. Keep V1 for stylesheet-ready ordering, numbered scripts and asynchronous mount timeouts.",
    "app.contentScripts.register",
  ],
  [
    "Only opening the caller's details is projected. The general action context and interleaved action and panel ordering remain on V1.",
    "app.experimental_sidebarFooter.register",
    "app.slots.sidebarFooterAction",
  ],
  [
    "Placement and URL only. No browser page handle.",
    "app.slots.experimental_browserToolbarAction",
  ],
  [
    "The host opens the panel. Custom open actions and the general action context remain on V1.",
    "app.slots.experimental_newThreadPanelAction",
  ],
  [
    "Only visible, available items can be activated. Customization, plugin administration and split gestures remain on V1.",
    "app.slots.experimental_sidebarNavigation",
  ],
  [
    "Only thread action tabs; not fixed or page tabs.",
    "app.slots.experimental_tab",
  ],
  [
    "Selected thread snapshots, choices and scoped rename only. Keep V1 for data hooks and the wider action context.",
    "app.slots.experimental_threadAction",
  ],
  [
    "Banner and card placement do not include the V1 dynamic visibility hook.",
    "app.slots.experimental_threadContextItem",
    "app.slots.experimental_threadContextSegment",
  ],
  [
    "Projects the active route, viewport, list scroll element and drawer closure. No ambient sidebar hooks.",
    "app.slots.experimental_threadList",
  ],
  [
    "Only row identifiers and display title; not bulk data hooks or complete thread snapshots.",
    "app.slots.experimental_threadRowMetadata",
  ],
  [
    "The renderer can claim exact tool names, not arbitrary predicates.",
    "app.slots.experimental_timelineRenderer",
  ],
  [
    "Visible text and selection are projected. No data hooks, attachments or general browser action context.",
    "app.slots.messageAction",
  ],
  [
    "No workspace file opener or unrestricted host context.",
    "app.slots.messageDirective",
  ],
  [
    "Regions and routing only. Title and badge hooks remain on V1.",
    "app.slots.navPanel",
  ],
  [
    "Static tools require an exportable schema. Raw parameter schemas remain on V1.",
    "bb.agents.registerTool",
  ],
  [
    "Only activation-time version 2 offers and compositions. No late declaration or thread-bound legacy provider.",
    "bb.experimental_environments.register",
  ],
  [
    "Only a live creation owned by the caller, once. An inert connection test is not evidence of live enrollment.",
    "bb.experimental_machines.bootstrap",
  ],
  [
    "Activation-only registration. No late re-declaration or cross-provider lookup.",
    "bb.experimental_machines.register",
  ],
  [
    "Inject a declared host service by host ID. No general worker client or arbitrary plugin addressing.",
    "bb.hosts.experimental_client",
  ],
  [
    "Host and server registrations are activation-only. Private setup, unavailable listings and late re-declaration remain on V1.",
    "bb.providers.register",
  ],
  [
    "Refresh declared state keys. Arbitrary tags and legacy group behavior stay on the compatibility path.",
    "bb.rpc.experimental_invalidate",
  ],
  [
    "Provide or inject a declared service. Keep arbitrary wire names, aliases and dynamic plugin targeting on the compatibility path.",
    "bb.rpc.register",
    "bb.sdk.plugins.callRpc",
  ],
  [
    "Usage sources have a domain registry. Other discovery consumers need a registry decision of their own.",
    "bb.sdk.plugins.experimental_discoverRpc",
  ],
  [
    "Only the keyboard layout projection, not general configuration.",
    "bb.sdk.system.config",
  ],
  [
    "Filtered readiness and usage only. Account, setup and raw error details remain on V1.",
    "bb.sdk.system.providerStates",
    "bb.sdk.system.usageLimits",
  ],
  [
    "Only the caller's metadata. Access to another plugin's namespace remains on V1.",
    "bb.sdk.threads.experimental_listPluginMetadata",
    "bb.sdk.threads.getPluginMetadata",
    "bb.sdk.threads.updatePluginMetadata",
  ],
  [
    "Creation uses the verified plugin origin. Alternate and delegated attribution remain on V1.",
    "bb.sdk.threads.fork",
    "bb.sdk.threads.spawn",
  ],
  [
    "Declared settings and live changes only. V1 setup reporting and unsupported field types remain on the old entry.",
    "bb.settings.define",
  ],
  [
    "One managed SQLite database during activation. No unrestricted database handle or arbitrary file selection.",
    "bb.storage.database",
  ],
];

export function attachLimitations(paths, issues) {
  const pending = new Map();
  for (const [reason, ...names] of limits) {
    for (const name of names) {
      if (pending.has(name))
        issues.push("Duplicate service limitation: " + name);
      pending.set(name, reason);
    }
  }
  for (const row of paths) {
    if (row.status === "open" && row.kind !== "review")
      issues.push("Missing service disposition: " + row.key);
    if (row.status !== "partial") continue;
    const reason = pending.get(row.name);
    if (!reason) issues.push("Unexplained partial service: " + row.key);
    else row.limitation = reason;
    pending.delete(row.name);
  }
  for (const name of pending.keys())
    issues.push("Stale service limitation: " + name);
}
