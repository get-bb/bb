---
name: thread-list
description: "Reads and changes the sidebar thread list's preferences: how threads are grouped, sorted, and filtered, which groups are hidden or collapsed, and what each row shows. Use when the user wants the sidebar organized differently, can't find a thread or project in it, or asks why it is ordered the way it is."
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
bb thread-list prefs set rowActions '["bb--core/pin","bb--core/archive"]'
```

## Preferences

| Key                                                                                                                                   | What it does                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organizationMode`                                                                                                                    | How threads are grouped: `project`, `machine`, or `chronological`                                                                                                               |
| `chronologicalSort`, `sortDirection`                                                                                                  | The sort field (`updated`, `created`, `alpha`, or `none`), and `default` (newest first for dates, A–Z for titles), `ascending`, or `descending`                                 |
| `sectionOrder`, `manualSectionOrder`, `machineSectionOrder`                                                                           | The order of groups                                                                                                                                                             |
| `threadLifecycles`                                                                                                                    | `["active"]` (default), `["archived"]`, or both; at least one. Archived threads load in pages                                                                                   |
| `hiddenGroups`                                                                                                                        | Groups moved into More: `threads`, `project:<id>`, `section:<id>`, `machine:<hostId>`, or `machine:no-machine`. `threads` applies in every organization. Pinned can't be hidden |
| `showEmptyProjects`                                                                                                                   | `true` by default. `false` leaves out projects with no visible thread; hidden threads and ones under Pinned don't count                                                         |
| `groupByReadStatus`                                                                                                                   | `false` by default. `true` puts unread threads above the rest                                                                                                                   |
| `environmentGrouping`                                                                                                                 | Whether threads that share a worktree become one row: `"auto"` (default; not when chronological), `false`, or `true`                                                            |
| `rowActions`                                                                                                                          | Up to three hover buttons. Default `["bb--core/archive"]`; `[]` leaves only the menu                                                                                            |
| `showProviderIcons`                                                                                                                   | `true` by default. The provider icon before each title                                                                                                                          |
| `showRowMetadata`                                                                                                                     | `false` by default. A line under the title where plugins show details, such as the PR number                                                                                    |
| `collapsedSections`, `collapsedProjects`, `collapsedThreads`, `collapsedEnvironments`, `collapsedThreadSections`, `collapsedMachines` | What is collapsed                                                                                                                                                               |

Row action keys are `bb--core/split`, `copyLink`, `read`, `pin`, `rename`,
`archive`, and `delete` (each with the `bb--core/` prefix), `thread-list/move`,
and another plugin's `<pluginId>/<actionId>`.

In the app these are under Organize and Filter in the list's header, and
Customize actions in a row's menu.

## Why the list looks the way it does

- **A thread or project is missing**: check `hiddenGroups`, `threadLifecycles`,
  and `showEmptyProjects`. Hiding a group keeps its threads, order, and collapse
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
