---
name: bots
description: "Creates and manages a personal Bot thread, its appearance, notes, tool access, and recurring check-in. Use for the Bot provider; use automations for standalone jobs."
---

# Bots

Create one with `bb thread spawn --project proj_personal --provider bots --title Moss --prompt "Help me care for the garden"`. The owner needs bb harness enabled and a signed-in model. Use normal thread commands to talk to or rename it.

Inspect the existing settings before editing: `bb bots show <thread>`. Only change settings at the owner's request. A check-in uses the owner's model account and posts in the same conversation. Confirm the interval and task before replacing the one existing schedule.

```sh
bb bots update <thread> '{"schedule":{"minutes":60,"prompt":"Look for a frost warning in Portland, Oregon."},"paused":false}'
bb bots update <thread> '{"paused":true}'
bb bots update <thread> '{"schedule":null}'
bb bots update <thread> '{"persona":"Keep updates short.","memory":"The garden has tomatoes."}'
bb bots update <thread> '{"look":[0,0,0,2]}'
```

Only the fields supplied change. Memory is replaced, not appended. The four look indices select character, color, expression and motion in the editor's order, starting at zero. The service is `bots`: read `profile(threadId)` and call `update(threadId, changes)`.

## Tool access

Inspect `capabilities` before changing tool access. New Bots start with all eight toolsets enabled. Existing Bots retain saved choices. At the owner's request, change just the named switches, e.g. `bb bots update <thread> '{"capabilities":{"shell":false,"subagents":false}}'`. The boolean keys are `webSearch`, `machines`, `filesystem`, `shell`, `skills`, `browser`, `pluginTools`, and `subagents`. Every toolset except web search needs separate confirmation for each call, scheduled or not. Shell and browser scripts run trusted code on a machine. Plugin tools act with the owner's access. Subagents launch visible bb harness children with independent tool access and usage; reports return automatically. Never approve on the owner's behalf.

## Pausing checks

Pausing prevents future submissions, not work already queued or running. Archive pauses the schedule. After unarchiving, resume with `{"paused":false}`. Missed checks coalesce. A submitted check is not proof that the model finished; inspect the conversation.
