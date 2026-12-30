---
name: bots
description: "Creates and manages a personal Bot thread, its appearance, notes, tool access, ongoing goal, learned preferences and scheduled work. Use for the Bot provider; use automations for standalone jobs."
---

# Bots

Create one with `bb thread spawn --project proj_personal --provider bb--bots --title Moss --prompt "Help me care for the garden"`. The owner needs a single-user bb, both the `bbHarness` and `bots` experiments enabled, and a signed-in model. Use normal thread commands to talk to or rename it.

Inspect the existing settings before editing: `bb bots show <thread>`. Only change settings at the owner's request. A check-in uses the owner's model account and runs in the same conversation. Confirm the interval and task before replacing the one existing schedule.

```sh
bb bots update <thread> '{"schedule":{"minutes":60,"prompt":"Look for a frost warning in Portland, Oregon."},"paused":false}'
bb bots update <thread> '{"goal":"Keep the balcony tomatoes healthy.","quiet":true}'
bb bots update <thread> '{"followUp":null}'
bb bots update <thread> '{"autoMemory":false,"learned":""}'
bb bots update <thread> '{"paused":true}'
bb bots update <thread> '{"schedule":null}'
bb bots update <thread> '{"persona":"Keep updates short.","memory":"The garden has tomatoes."}'
bb bots update <thread> '{"look":[0,0,0,2]}'
```

Only the fields supplied change. Memory is replaced, not appended. The four look indices select character, color, expression and motion in the editor's order, starting at zero. The service is `bb--bots`: read `profile(threadId)` and call `update(threadId, changes)`.

## Memory, goals and follow-ups

Automatic learning is on by default. A Bot may save short exact preferences from the latest owner message in `learned`, separate from confirmed `memory`. Never save secrets. Turning off `autoMemory` stops learning, not erasure. Set `learned` to an empty string to clear the list; history remains.

A nonempty `goal` authorizes up to three automatic follow-ups, one pending at a time. Changing the goal cancels the old plan and resets the allowance. Inspect `followUpBudget` and `followUp` first. To schedule one manually, supply `followUp: {at, prompt}` with an absolute Unix timestamp in milliseconds 5 minutes–30 days ahead. Cancel with null. A goal alone won't wake the Bot. The recurring schedule is independent. With `quiet` on, report useful findings, reminders and blockers; for a quiet scheduled check with no news, return only `NO_UPDATE`. Never use this to skip a human reply.

## Progress in chat

For a long interactive task, use `send_update({ text })` (in a script, `await tools.send_update({ text })`) when you have a concrete finding that is useful before you finish. Continue working and give the result normally. Don't narrate steps or repeat the update. Up to three distinct updates of 1–1000 characters per input. Don't use it for quiet checks or in a detached script; return the result for the main conversation instead.

## Tool access

Inspect `capabilities` before changing tool access. New Bots start with all nine toolsets enabled. Existing Bots retain saved choices. At the owner's request, change just the named switches, e.g. `bb bots update <thread> '{"capabilities":{"shell":false,"subagents":false}}'`. The boolean keys are `webSearch`, `machines`, `filesystem`, `shell`, `skills`, `browser`, `pluginTools`, `bbSdk`, and `subagents`. Bots follow bb harness's live tool-mode setting (code-only by default), host restrictions and ordinary tool permissions. There is no extra approval before enabled tools run, even in scheduled work. Shell, browser scripts, the owner-level bb SDK (including writes and deletes), plugin tools and child threads can have overlapping access. Never work around an opt-out through another tool. Delegate only at the owner's explicit request. Subagents start visible bb harness threads with independent access and model usage. Use native background tasks to inspect or stop scripts. The Bot settings tool and tools with their own questions can still ask for input.

## Pausing checks

Pausing prevents future submissions, not work already queued or running. Archive pauses the schedule. After unarchiving, resume with `{"paused":false}`. Missed checks coalesce. A submitted check is not proof that the model finished; inspect the conversation.
