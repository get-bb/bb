---
name: task-dependencies
description: "Read or change which bb tasks block which. Use before starting a task, or when work on one task has to wait for another."
---

# Task dependencies

Before you start a task, check that nothing blocks it:

```sh
bb task-dependencies show <task-key> [--json]
```

Record or remove a blocker:

```sh
bb task-dependencies add <task-key> <blocker-key> [--json]
bb task-dependencies remove <task-key> <blocker-key> [--json]
```

`<blocker-key>` is the task that has to finish first. A blocker stops counting when it is done or canceled.
