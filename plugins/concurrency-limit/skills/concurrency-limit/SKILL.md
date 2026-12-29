---
name: concurrency-limit
description: "Changes how many bb threads run at once, overall or per machine. Use when threads stay queued or a machine is overloaded."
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
