---
name: thread-list
description: "Changes how the sidebar thread list is grouped, sorted, and filtered. Use to reorganize it, or when a thread or project is missing from it."
---

# Thread list preferences

```sh
bb thread-list prefs list [--json]
bb thread-list prefs get <key> [--json]
bb thread-list prefs set <key> <value> [--json]
bb thread-list prefs reset <key> [--json]
```

`set` takes JSON, and reads a bare word as a string. It replaces the whole
value, so for a list include the entries to keep. A value that doesn't fit fails
with `invalid_preference_value` and changes nothing. Open windows update at
once.

Sections, and which section a thread is in, belong to bb core: use
`bb thread section` and `bb thread update`.

## Common changes

```sh
bb thread-list prefs set organizationMode machine
bb thread-list prefs set manualSectionOrder '["pinned","sections","threads"]'
bb thread-list prefs set hiddenGroups '["threads","project:proj_example"]'
bb thread-list prefs set threadLifecycles '["active","archived"]'
bb thread-list prefs set showArchived true
bb thread-list prefs set rowActions '["bb--core/pin","bb--core/archive"]'
```

## Preferences

| Key                                                                                                                                   | What it does                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `organizationMode`                                                                                                                    | How threads are grouped: `project`, `machine`, or `chronological`                                                                                                                          |
| `chronologicalSort`, `sortDirection`                                                                                                  | The sort field (`updated`, `created`, `alpha`, or `none`), and `default` (newest first for dates, A–Z for titles), `ascending`, or `descending`                                            |
| `sectionOrder`, `manualSectionOrder`, `machineSectionOrder`                                                                           | The order of groups                                                                                                                                                                        |
| `threadLifecycles`                                                                                                                    | Main list filter: `["active"]` (default), `["archived"]`, or `["active","archived"]`. Selecting both keeps archived children under active parents                                          |
| `showArchived`                                                                                                                        | `false` by default. `true` opens the separate archive by date without changing the main list filter. `bb thread list --archived` lists them too                                            |
| `hiddenGroups`                                                                                                                        | Items moved into More: `threads`, `archived`, `project:<id>`, `section:<id>`, `machine:<hostId>`, or `machine:no-machine`. `threads` applies in every organization. Pinned can't be hidden |
| `showEmptyProjects`                                                                                                                   | `true` by default. `false` leaves out projects with no visible thread; hidden threads and ones under Pinned don't count                                                                    |
| `groupByReadStatus`                                                                                                                   | `false` by default. `true` puts unread threads above the rest                                                                                                                              |
| `environmentGrouping`                                                                                                                 | Whether threads that share a worktree become one row: `"auto"` (default; not when chronological), `false`, or `true`                                                                       |
| `rowActions`                                                                                                                          | Up to three hover buttons. Default `["bb--core/archive"]`; `[]` leaves only the menu                                                                                                       |
| `showProviderIcons`                                                                                                                   | `true` by default. The provider icon before each title                                                                                                                                     |
| `showRowMetadata`                                                                                                                     | `false` by default. A line under the title where plugins show details, such as the PR number                                                                                               |
| `collapsedSections`, `collapsedProjects`, `collapsedThreads`, `collapsedEnvironments`, `collapsedThreadSections`, `collapsedMachines` | What is collapsed                                                                                                                                                                          |

Row action keys are `bb--core/split`, `copyLink`, `read`, `pin`, `rename`,
`archive`, and `delete` (each with the `bb--core/` prefix), `thread-list/move`,
and another plugin's `<pluginId>/<actionId>`.

In the app these are under Organize and Filter in the list's header, Customize
actions in a row's menu, and the Archived view. In Customize list, uncheck
Archived to move its button into More without changing the filter. The separate
archive only shows children under archived parents. Parents start collapsed
each time you open it. To find a child archived on its own, select Archived
in the main list's Filter.

## Why the list looks the way it does

- **A thread or project is missing**: check `hiddenGroups`, `showEmptyProjects`, `threadLifecycles`,
  and the Archived view. Hiding a group keeps its threads, order, and collapse
  state.
- **Updated at order**: active threads come first, newest-created first.
  Inactive ones go by when they last needed attention. A child also moves up
  when its status changes, so finishing moves it without making it unread.
  Reading or renaming doesn't move it.
- **Collapsed groups** stay collapsed when threads in them appear or become
  unread. Opening a thread reveals its groups in that window only.
- **By read status**: parents start collapsed without changing
  `collapsedThreads`, `environmentGrouping` is ignored, and the open thread
  stays put until you open another.
- **Children** in their parent's worktree sit directly under it.
- **A new thread** goes in the group it was started from. Pinned makes a pinned
  thread, a section its section, and an environment row reuses that environment.
  Project, machine, and general groups start it unsectioned and unpinned.

## From code

`setPreference` is the RPC. Every write goes out on the plugin's `preferences`
realtime channel as `{ key, value, origin }`. Pass your own `origin` to
recognize your write; the CLI sends null.

On first load the plugin copied any changed `sidebar.*` values from
`bb settings ui`. The two are independent since then.
