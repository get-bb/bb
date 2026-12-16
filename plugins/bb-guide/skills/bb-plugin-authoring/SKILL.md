---
name: bb-plugin-authoring
description: "Create or change BB plugins and Plugin SDK extensions, including CLI commands, agent tools, providers, and UI surfaces."
---

# Author BB plugins

A BB plugin is a TypeScript package that can add server behavior, agent
capabilities, host-rendered UI, or a frontend bundle.

Use the current SDK types and repository source as the contract. This skill
routes to detailed references, but the installed BB version decides the exact
API.

## Implement and verify

Inspect the affected package and current SDK declarations to select backend,
frontend, or both. Build the plugin and verify the affected contracts and user
workflow. Install or reload when a live check is needed for the requested work.

To find where a plugin can extend the app, open the Plugin Guide in bb or
at https://getbb.app/plugin-guide.

Use bb plugin new <name> for a new plugin. The scaffold includes frontend files.
Use bb plugin new <name> --next to opt in to server and app Context.
Declare core dependencies in inject. The legacy token is opt-in per entry.
Remove `bb.app` and those files when the plugin is headless.

Use `bb plugin new hello --services` only for the private services preview.
It does not install dependencies. Read `bb guide plugins` and the generated
README, obtain a trusted local @get-bb/plugin tarball, then run `npm test`
for an offline provider check. The starter's build script runs `bb plugin build --services` with services.json.
Install .bb-preview/package. Verify settings against
`bb plugin call example/hello current`. This is not the --next workflow.

Assess V1 and Context preview source with
`bb plugin migrate [path] --services --dry-run --json`. This reports
candidate imports, wire aliases and review gaps per entry. Do not apply
as a patch. Review contracts and grants, preserve old aliases, decide
state versus events and verify rollback with old and new callers.
The command without preview flags changes the SDK layout instead.

New public Plugin SDK surfaces use the experimental\_ prefix except on
`@get-bb/plugin-sdk/next`, where the path marks the preview and names are
unprefixed. Add an entry in docs/api_to_audit.md, a Plugin Guide card and
the API inventory in the same change.

## Read only the relevant reference

### Start, package, and release

- Read references/quickstart.md for the first plugin, manifest fields,
  branding, plugin ids, builds, installs, and dependencies.
- Read references/distribution.md for per-entry Next migration, doctor, graph,
  exact API lookup, updates, Git or npm
  release, multi-plugin repositories, getting listed on the public
  marketplace, custom marketplaces, and store text.

### Backend

- Read references/backend-foundation.md for the factory (and which reference
  covers each `bb.*` member), logging, settings, storage, server information,
  and host entries.
- Read references/backend-context.md for the opt-in `/next` server and host
  Context APIs, thread methods, event streams and queue actions, background workers, cron schedules, service declarations,
  effects and typed remote namespaces.
- Read references/resources.md for injected machine and workspace resources.
- Read references/client-context.md for React Context hooks, app services, live remote snapshots,
  subscriptions and server invalidation.
- Read references/backend-sdk.md for the `bb.sdk` area map, threads, plugin
  metadata, files, terminals, attachments, calls to another plugin's RPC, and
  thread files with the `thread.delete_finalize` hook.
- Read references/backend-api-index.md to check every public backend, host,
  AI-service, and test export.
- Read references/backend-events.md for lifecycle events, the dispatch hook,
  environment providers, HTTP, RPC, realtime, background services, and
  schedules.
- Read references/backend-machines.md for machine providers, core project source
  setup, enrollment/bootstrap helpers, and server access.
- Read references/backend-cli-agents.md for CLI commands, input forms, agent
  tools, agent configuration, and helper AI services.
- Read references/providers.md only when the plugin registers an agent
  provider or contributes provider environment variables. Its contract lives
  in docs/provider-plugin-api.md and docs/provider-bridge-protocol.md in the
  bb repository.
- Read references/provider-bridge-api-index.md to check every public provider
  bridge, bridge-test, and ACP export.
- Read references/backend-ui-lifecycle.md for host-rendered UI, status, cleanup,
  and reload behavior.

### Frontend

- Read references/frontend-registration.md for definePluginApp, definePlugin,
  plugin-owned slots, thread header and Browser toolbar controls.
- Read references/frontend-thread-list.md to replace the sidebar thread list
  (`experimental_threadList`), read live threads, and window rows against the
  sidebar's scroll element.
- Read references/exclusive-slots.md for which plugin draws a one-plugin
  surface (composer, thread list, navigation, renderers, thread outline, file
  openers, code fences, directives) and how a plugin may write that pick.
- Read references/frontend-thread-header-row.md to add a full-width row under
  the thread header (`experimental_threadHeaderRow`), such as a tab strip, or
  to replace the thread title in the header (`experimental_threadHeaderTitle`).
- Read references/frontend-thread-rail.md to replace bb's thread outline
  (`experimental_threadRailOutline`), add an item to the rail beside the
  conversation (`experimental_threadRail`), read a thread's prompts and what
  the pane shows, or reveal a message.
- Read references/frontend-sidebar-navigation.md for navigation providers
  (rail or list placement) and controls beside the sidebar toggle.
- Read references/frontend-thread-row-metadata.md to add a badge to every thread
  row (`experimental_threadRowMetadata`) or draw those badges on your own rows.
- Read references/frontend-panel-tabs.md to list the side panel's open tabs,
  bb's included, and select or close them.
- Read references/frontend-thread-context-card.md to add a row or section to
  the thread context card beside each thread's transcript, or for a context
  segment's focus handoff and related-thread data.
- Read references/frontend-collapsible-stack-card.md to show a collapsible
  card above a thread's composer (`experimental_CollapsibleStackCard`) from
  your provider's extension state.
- Read references/frontend-pull-requests.md to show bb's pull request badge
  (`experimental_ThreadRowMetadata`) or a thread's GitHub pull request on a row,
  or to migrate off `experimental_useSidebarThreadPullRequest`.
- Read references/git-reads.md to read an environment's git status, changed
  files or diffs, or to migrate off the retired `environments.status` and
  `diff*` SDK methods.
- Read references/frontend-api-index.md to check every public frontend
  runtime value and type export.
- Read references/frontend-core-slots.md for trusted content scripts, homepage,
  settings, navigation, thread panels, environment and machine provider
  inputs, interactions, sidebar actions, file openers, the provider directory,
  and tab API migration.
- Read references/frontend-renderer-slots.md for source, diff, message,
  timeline, palette, and provider-icon renderers or actions.
- Read references/frontend-components.md for ThreadChat, provider controls,
  source and diff viewers, links, panels, the new-thread composer, and shared
  icons.
- Read references/frontend-hooks-and-ui.md for hooks, composer customization,
  vendored components, runtime shims, crash isolation, and styling.
- Read references/frontend-navigation.md to open or link a thread, a message
  in it, the New thread screen, settings, or an installed plugin's management
  page.

### Testing

- Read references/frontend-testing-api-index.md to check every frontend test
  runtime value and type export.
- Read references/testing.md before you add tests or run a live plugin loop,
  and for reference plugins to copy from.

## Contract rules

- Parse freeform input at the boundary and pass typed values internally.
- Declare only manifest fields and settings that the plugin implements.
- Keep secret settings on the server.
- Treat frontend parameters and persisted values as untrusted input.
- Return bounded CLI and agent-tool output.
- Document plugin commands, settings, and operating constraints in the plugin's
  own `skills/` directory. The core CLI skill owns generic plugin management,
  not individual plugin behavior.
- Dispose every service, schedule, listener, content script, and resource.
- Use SDK host components and navigation for host-owned behavior.
- Use vendored UI source for plugin-owned controls.
- Keep experimental names until the public API audit stabilizes them.
- Use current names. Compatibility aliases can warn and can expire after one
  release. Removed APIs can throw.
- Run bb plugin types when SDK declaration versions can drift.
- Run bb plugin build before install, release, or publishing, and
  bb plugin publish --check before a release meant for the public marketplace.

## Verification

Confirm the backend contract, frontend contract, manifest, generated bundle,
and live behavior that the change affects. Use focused tests for failure-prone
policy and lifecycle behavior.
