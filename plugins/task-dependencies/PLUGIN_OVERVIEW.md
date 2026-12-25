Say which tasks block which. A blocked task shows a **Blocked** badge in the Tasks list and on the board, and the task's page lists what it waits for and what waits for it.

## What you get

- A Dependencies section on each task. Type a task key to add a blocker.
- A badge on every task that has an open blocker. It goes away when the blocker is done or canceled.
- Links between tasks in different projects.
- A check that stops two tasks from blocking each other, also through other tasks.

This plugin needs the Tasks plugin. It waits while Tasks is off, and keeps its links.

## For agents and scripts

- `bb task-dependencies show <task-key>` shows what blocks a task and what it blocks.
- `bb task-dependencies add <task-key> <blocker-key>` adds a blocker.
- `bb task-dependencies remove <task-key> <blocker-key>` removes one.

Add `--json` for machine-readable output.
