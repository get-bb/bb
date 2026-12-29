---
name: bb-plugin-authoring
description: "Builds and changes bb plugins: server code, CLI commands, agent tools, providers, and app UI. Use to make, fix, or migrate a plugin. To publish one, use publish-a-plugin."
---

# Author bb plugins

A bb plugin is a TypeScript package that can add server behavior, agent tools,
and UI. The installed bb version decides the exact API, so check names against
its SDK types rather than from memory.

## Which API

| The plugin                                                  | Do this                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| is new                                                      | `bb plugin new <name>`, on `@get-bb/plugin-sdk` (`bb.*`, called V1 here) |
| uses `@get-bb/plugin-sdk`                                   | Stay on it. It is supported and needs no migration                       |
| uses `@get-bb/plugin` (`ctx.*`), the preview of the new API | Stay on it, and check names in its installed types                       |
| uses the `@get-bb/plugin-sdk/next` preview                  | Keep a small fix there                                                   |

`@get-bb/plugin` still changes from release to release. Use it for a new plugin,
or move a plugin to it, only when the user asks for the new API:
`bb plugin new <name> --preview-api`, or `bb plugin migrate --api`.

The scaffold includes frontend files. For a plugin without UI, remove them and
`bb.app`.

The references use the V1 names. Behavior is the same in the preview, but many
names differ. For a plugin on `@get-bb/plugin`, look up each call in
[references/renamed-api-index.md](references/renamed-api-index.md) and do not
guess. For example, `bb.agents.registerTool` is `ctx.agents.tool` there, and
`app.slots.experimental_tab` is `ctx.shell.tab.add`.

## Work

1. Read the plugin and the current SDK types. For a new plugin, read
   [references/quickstart.md](references/quickstart.md) first. Only for
   `@get-bb/plugin`, read [references/plugin-api.md](references/plugin-api.md)
   and copy from [references/common-jobs.md](references/common-jobs.md). To draw
   the composer, thread list or navigation yourself, read
   [references/replace-parts.md](references/replace-parts.md).
   To ask other plugins with a hook, read
   [references/ask-plugins.md](references/ask-plugins.md).
2. Find where the app can be extended in the Plugin Guide, in bb or at
   https://getbb.app/plugin-guide. Then read only the references for the parts
   you change.
3. Make the change. Run `bb plugin types` if the SDK types may be out of date.
4. Run focused tests and `bb plugin build`. Install or reload the plugin when
   the request needs a live check, and try the user's workflow.

## Rules

- Parse input at the boundary. Treat frontend parameters and stored values as
  untrusted.
- Keep secret settings on the server.
- Limit the size of CLI and agent-tool output.
- Clean up every service, schedule, listener, content script, and resource.
- Use the SDK's components and navigation for what bb owns, and vendored UI
  source for your own controls.
- Declare only manifest fields and settings that the plugin implements.
- Use current names. An alias can warn and disappear after one release, and a
  removed API can throw. Keep `experimental_` names as they are.
- Document the plugin's commands, settings, and limits in its own `skills/`
  directory.
- Inside the bb repository, a new bb service that is not settled yet goes in
  `@get-bb/plugin/bb-only`. Add an entry in `docs/api_to_audit.md`, a Plugin Guide card, and the API inventory in the same
  change.

## References: start, test, release

| Task                                                                                                    | Read                                                     |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| A first plugin, manifest, branding, IDs, builds, installs, dependencies                                 | [references/quickstart.md](references/quickstart.md)     |
| Tests, a live plugin loop, example plugins to copy from                                                 | [references/testing.md](references/testing.md)           |
| Doctor, graph, API lookup, updates, Git or npm release, several plugins in one repository, marketplaces | [references/distribution.md](references/distribution.md) |

## References: backend

| Task                                                                                                    | Read                                                                     |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| The factory, which reference covers each `bb.*` member, logging, settings, storage, host entries        | [references/backend-foundation.md](references/backend-foundation.md)     |
| Threads, plugin metadata, files, terminals, attachments, another plugin's RPC, `thread.delete_finalize` | [references/backend-sdk.md](references/backend-sdk.md)                   |
| Lifecycle events, the dispatch hook, environment providers, HTTP, RPC, realtime, services, schedules    | [references/backend-events.md](references/backend-events.md)             |
| CLI commands, input forms, agent tools and configuration, helper AI services                            | [references/backend-cli-agents.md](references/backend-cli-agents.md)     |
| Machine providers, project checkout, enrollment, server access                                          | [references/backend-machines.md](references/backend-machines.md)         |
| An agent provider, or provider environment variables                                                    | [references/providers.md](references/providers.md)                       |
| Host-rendered UI, status, cleanup, reload                                                               | [references/backend-ui-lifecycle.md](references/backend-ui-lifecycle.md) |
| An environment's git status, files, or diffs, or replacing `environments.status` and `diff*`            | [references/git-reads.md](references/git-reads.md)                       |

The provider contract itself is in `docs/provider-plugin-api.md` and
`docs/provider-bridge-protocol.md` in the bb repository.

Only for a plugin on the `/next` preview:

- [references/backend-context.md](references/backend-context.md): server and
  host Context, thread methods, event streams, workers, schedules, services, and
  remote namespaces.
- [references/resources.md](references/resources.md): injected machine and
  folder resources.
- [references/client-context.md](references/client-context.md): React Context
  hooks, app services, live snapshots, and invalidation.

## References: frontend

| Task                                                                                                                             | Read                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `definePluginApp`, `definePlugin`, plugin-owned slots, thread header and Browser toolbar controls                                | [references/frontend-registration.md](references/frontend-registration.md)                     |
| Homepage, settings, navigation, thread panels, provider inputs, sidebar actions, file openers, content scripts, the tab API move | [references/frontend-core-slots.md](references/frontend-core-slots.md)                         |
| ThreadChat, provider controls, source and diff viewers, links, the new-thread composer, icons                                    | [references/frontend-components.md](references/frontend-components.md)                         |
| Hooks, composer customization, vendored components, crash isolation, styling                                                     | [references/frontend-hooks-and-ui.md](references/frontend-hooks-and-ui.md)                     |
| Source, diff, message, timeline, palette, and provider-icon renderers                                                            | [references/frontend-renderer-slots.md](references/frontend-renderer-slots.md)                 |
| Open or link a thread, a message, the New thread screen, settings, or a plugin's page                                            | [references/frontend-navigation.md](references/frontend-navigation.md)                         |
| Which plugin draws a surface that only one can, and how to set that choice                                                       | [references/exclusive-slots.md](references/exclusive-slots.md)                                 |
| Replace the sidebar thread list, read live threads, window rows                                                                  | [references/frontend-thread-list.md](references/frontend-thread-list.md)                       |
| Navigation providers, and controls beside the sidebar toggle                                                                     | [references/frontend-sidebar-navigation.md](references/frontend-sidebar-navigation.md)         |
| A badge on every thread row, or those badges on your own rows                                                                    | [references/frontend-thread-row-metadata.md](references/frontend-thread-row-metadata.md)       |
| A row under the thread header, or a different thread title                                                                       | [references/frontend-thread-header-row.md](references/frontend-thread-header-row.md)           |
| The thread outline, the rail beside the conversation, a thread's prompts, revealing a message                                    | [references/frontend-thread-rail.md](references/frontend-thread-rail.md)                       |
| The thread context card, a context segment's focus, related-thread data                                                          | [references/frontend-thread-context-card.md](references/frontend-thread-context-card.md)       |
| A collapsible card above the composer                                                                                            | [references/frontend-collapsible-stack-card.md](references/frontend-collapsible-stack-card.md) |
| The side panel's open tabs                                                                                                       | [references/frontend-panel-tabs.md](references/frontend-panel-tabs.md)                         |
| bb's pull request badge or a thread's pull request, or replacing `experimental_useSidebarThreadPullRequest`                      | [references/frontend-pull-requests.md](references/frontend-pull-requests.md)                   |

## Check that an export exists

These generated files list every public export:

- [references/renamed-api-index.md](references/renamed-api-index.md): the
  name of each V1 call, hook and export in the `@get-bb/plugin` preview.
- [references/backend-api-index.md](references/backend-api-index.md): backend,
  host, AI services, and tests.
- [references/frontend-api-index.md](references/frontend-api-index.md): frontend
  values and types.
- [references/frontend-testing-api-index.md](references/frontend-testing-api-index.md):
  frontend tests.
- [references/provider-bridge-api-index.md](references/provider-bridge-api-index.md):
  provider bridge, bridge tests, and ACP.
