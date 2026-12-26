---
name: pi-provider
description: "Covers what bb supports on Pi threads: editing sent messages and compacting context. Use when editing, rerunning, or compacting a Pi thread, or when one of those fails."
---

# Pi provider

- `bb thread edit-message` edits and reruns an eligible user message.
- `bb thread compact` compacts an idle or errored thread.

Inspect the thread first with `bb thread show <thread-id> --json`. The operation
is done only once the provider confirms it.

Models and execution options depend on the machine: read them with
`bb provider models` for the host that runs the thread.
