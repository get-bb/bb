---
name: pi-provider
description: "Inspect BB Pi provider support for message editing, context compaction, and Pi extension status lines."
---

# Pi provider

Pi supports editing and rerunning eligible user messages and compacting idle or
errored threads through the core `bb thread edit-message` and `bb thread compact`
commands. Inspect the thread first and use live command help for arguments.
Provider confirmation determines whether the operation completed.

Pi extension statuses (`ctx.ui.setStatus`) show above a Pi thread's composer.
Read the latest snapshot from `bb thread log <thread> --format json --all`:
the last `thread/extensionState/updated` event whose `kind` is
`provider-pi/extension-status` carries `{ statuses: [{ key, text }] }`. Pi
extension widgets, notifications and titles are not shown.

Use the target host's provider catalog for available models and execution options.
