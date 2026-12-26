---
name: concurrency-limit
description: "Inspects and changes how many bb threads may run at once, overall and per machine. Use when threads stay queued instead of starting, when a machine is overloaded, or when asked to cap, pause, or lift concurrent threads."
---

# Concurrency limits

```sh
bb concurrency-limit status --json
bb concurrency-limit global [unlimited|<limit>] [--json]
bb concurrency-limit host <host-id> [auto|<limit>] [--json]
```

- Leave out the value to read a limit. Get host IDs from `bb machine list`.
- The overall limit defaults to `unlimited`. A host defaults to `auto`, one
  thread per available processor.
- `0` pauses new work; it does not mean unlimited.

Change only the scope the user asked about, then check `status` again.
