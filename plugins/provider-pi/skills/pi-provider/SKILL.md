---
name: pi-provider
description: "Covers editing sent messages and compacting context on Pi threads. Use when doing either, or when one fails."
---

# Pi provider

- `bb thread edit-message` edits and reruns an eligible user message.
- `bb thread compact` compacts an idle or errored thread.

Inspect the thread first with `bb thread show <thread-id> --json`. The operation
is done only once the provider confirms it.

Models and execution options depend on the machine: read them with
`bb provider models` for the host that runs the thread.
