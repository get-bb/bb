---
kind: instruction
title: bb Guide - Usage
summary: Where to find provider usage limits and thread context usage.
intent: Help users and agents read the usage indicators in BB and the CLI.
editingNotes: Keep the locations and commands accurate against the app and CLI.
---
Provider usage limits

With the Provider usage plugin enabled, open Provider usage in the sidebar
footer. If the shortcut is hidden, look in More. You can also open
Settings > Installed plugins > Provider usage.

Select a machine or a shared pool to see its accounts. Each quota window shows
the percentage of the account's limit used and the time until the limit resets,
when the provider reports those values.

Run `bb settings usage --json` for host-local provider limits. Use
`--machine <id-or-name>` to select a machine and `--refresh` to fetch fresh
values. Use the Provider usage panel to see shared pool accounts.

Thread context indicator

Click the context ring in the thread composer to see tokens used, total context
capacity, and the percentage left. An Estimated context label marks an estimate.
Select Show details for a breakdown when available. The ring appears once BB
has a context measurement.

Run `bb thread context <id>` to see the latest recorded measurement and any
available breakdown. From inside the thread, use `bb thread context --self`.
Add `--json` for machine-readable output. The command reads stored data
without starting a provider request.

The context popover and CLI show session cost when the provider reports it.
