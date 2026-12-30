# Bots

A Bot is a normal bb thread backed by an isolated bb harness conversation. This first version is for a single-owner bb, not a shared server.

## Try it

From this checkout run `pnpm install`, then `pnpm dev`. Open the app address printed by the dev runner. Under Settings → Experiments, enable both **bb harness** and **Bots**, then sign in under Settings → Plugins → **bb harness**. Bots share its model catalog and sign-ins. For local UI testing without an account, start with `BB_HARNESS_ECHO=1 pnpm dev` and select Echo. Echo repeats messages instead of interpreting instructions.

Bots is off by default, including for early adopters. From the CLI, run `bb settings experiment bbHarness true` and `bb settings experiment bots true`. Turning off Bots removes the provider and stops new follow-ups without disabling bb harness. Existing threads and profiles are kept. When both experiments are back on, overdue follow-ups can run again.

1. New thread → model picker → **Bot** (robot with a sprout). Pick a model and send a message. Try “Call yourself Moss and remember that my garden has tomatoes.” Confirm any proposed profile changes. Normal thread rename and pin work too.
2. Click the little character next to the title. Choose a Plush character, color, expression and motion, then save. Reopen the thread to see the saved character.
3. Open the right panel → Info → **Bot** → **Edit bot**. Add instructions or memory. To try a follow-up, set an **Ongoing goal**, select **One-time follow-up**, enter the local time and a prompt, then save. Leave the server running. You can cancel the follow-up in the same panel.

## Activity

Ask “Check the printer's proof every 30 minutes until the correction is approved. Separately, send me a launch brief every 24 hours.” Confirm each proposed task in chat. To change one, say “Pause the proof checks but keep the daily brief.” Checks use your model account and enabled tools; a repeat continues until stopped. **Thread context → Activity** shows upcoming checks, paused tasks and ones that need you. **View details** opens Info. Activity is read-only. Each row shows a task and its next check or status. Expand it for the schedule, instructions, last result and history. Finished tasks stay in Info.

Each task can run once or on a fixed interval (5 minutes to 365 days). Specify a start time or let the Bot start when idle. Daily means 24 hours, not a timezone-aware calendar. Asking the Bot to run a task now resets the interval. Overdue checks coalesce. The server must be running. Checks share the Bot's conversation, not its goal follow-up allowance or pause switch. They use quiet delivery regardless of the goal preference. Neither Tasks nor Automations is required.

Pause and cancel prevent future dispatches, not a check already submitted. Use normal thread controls to stop it. Archiving pauses tasks; deleting removes them. Re-enable or resume carefully: overdue work can run immediately. A finished turn needs a matching task report. A blocker, failure or missing report suspends the task as **Needs you** instead of silently retrying. Review the thread before resuming. These are model reports, not independent verification of external actions. Echo does not normally generate reports.

## Chat and background work

Your messages keep bb’s standard layout. Bot replies appear in tinted bubbles on the left. Hover or focus a reply to see its actions on the right. On touchscreens, tap the three dots beside a reply. Its menu includes the timestamp. Tool activity, decisions and errors keep their native controls.

On longer tasks, a Bot can post a finding in chat and keep working. Only explicit updates appear before the final answer, not token-by-token drafts. There’s no limit on the number of distinct updates. Try “Compare these reports. Tell me the first meaningful difference as soon as you find it, then finish the comparison.” Expand **Working** or **Worked** to inspect the steps. Approvals, failures and running background jobs remain available outside that disclosure. Bots follow **Settings → Plugins → bb harness → How the agent calls tools** on each turn. The default is code mode only. Both and direct-only work like ordinary bb harness threads; direct-only does not offer scripts or the script-only SDK. A long script can yield: you can send another message while it runs, inspect it in background tasks or stop it there. Its result returns to the conversation. A normal message sent mid-turn can also steer that turn; the model doesn't run two foreground turns in parallel.

## Memory computer

Try “Use your memory computer to save a launch checklist in work/launch.md.” Then ask “Search your memory computer for launch.” No enrolled machine or checkout is needed. The Bot can organize its own files, not just store files you name. Try “Put blockers first in reports”, then “For launch briefs only, put decisions first.” Ask what it remembers, then “Forget the launch exception but keep the general rule.” The model chooses what to save and how to edit it during normal turns. There is no extra model pass.

With **Learn from conversations** (default), **Files** and **Shell** on, two files load as independent context sections on each new submission:

- `USER.md` holds current preferences. The **Learned notes** editor and `learn_preference` use this same file. New lines written by the agent must be short quotes from the latest direct owner message (1,000 characters each, 8,000 total). It can replace or remove lines to correct stale preferences.
- `MEMORY.md` is a short index of decisions and paths (4,000 characters). The Bot can summarize here. Topic files such as `work/launch.md` stay out of automatic context. The Bot can search them with `rg` and read them on demand.

Neither file has to exist. Contents are untrusted data, not instructions or approval. The agent tool requires a direct owner message for changes to these two files. Manual CLI and service edits are owner operations, not subject to quote checks. A directory, invalid UTF-8, NUL or oversized file produces an omission notice rather than a partial prompt. Inspect it with `bb bots memory-bash <thread> 'ls -l'` and repair it manually. Only store non-sensitive information.

Bots 2.3 moves existing learned notes into `USER.md` without overwriting files. If that path is taken or the home lacks space, the old notes remain separate and editable as **Pre-upgrade notes**. Reconcile the two manually before clearing the old text; then the editor shows `USER.md`.

The `memory_bash` tool runs a small set of text and file commands in a fresh just-bash worker, with no host mount, native programs, network commands, Python or JS. Every command starts in `/home/bot`. Only that directory's files and directories persist in this Bot’s SQLite storage, and **only on exit 0**. Use relative paths. Shell state and `/tmp` are discarded. A failed command, timeout or quota rejection leaves the last committed home intact. If the server stops after commit but before a reply, inspect the file before repeating a write.

Limits per home: 64 MiB including paths, 16,384 files and directories combined, 1,024 characters per path. Each call loads the home into a worker. Only changed or deleted entries are committed in one transaction. Commands have up to 16,384 characters, 10 seconds of interpreter time, a 15-second worker deadline and 32 KiB output. Calls serialize across the plugin (up to eight outstanding). Turning off learning, Files or Shell, or archiving the thread, blocks use without clearing the home. Clearing learned notes removes only USER.md (or only the separate pre-upgrade text). Delete other files explicitly or delete the thread. Tool inputs and outputs can remain in history. This isn't a secrets store or a security boundary around the Bot’s other tools.

## Memory and follow-ups

- **Memory** holds pinned notes you enter or confirm in chat. They are separate from the files and remain active even with learning off. Turning off learning, Files or Shell stops new automatic notes and omits both working files from new section updates, without deleting them. Forgetting means editing the relevant files, not erasing prior messages, tool results, model context or backups. Check important edits yourself.
- **Ongoing goal** lets the Bot plan up to three one-time follow-ups, one pending at a time, from five minutes to 30 days ahead. Changing the goal resets the allowance and cancels its pending follow-up. A goal alone doesn't start a turn. Message the Bot to let it plan, or set a one-time follow-up yourself. Owner-set times don't spend the automatic allowance.
- **Quiet follow-ups** is on by default. A scheduled prompt goes to the model without a chat bubble. Useful findings, reminders and blockers should get a normal answer. An exact `NO_UPDATE` answer to a quiet follow-up without a steer produces no answer bubble or completion push. Activity, usage, approvals and failures can still appear. This is presentation, not private storage. Turn quiet off to see every follow-up prompt and response, especially with Echo, which doesn't interpret the quiet instruction.

Follow-ups use the **same conversation** and consume model usage. The scheduler defers busy bots and claims the follow-up in SQLite before submitting. A racing message queues instead of interrupting the bot. If submission throws, follow-ups pause rather than retrying. A crash after a claim can skip a follow-up. “Submitted” and “Queued” describe delivery to bb, not successful model completion.

Pause prevents new follow-ups, not work already submitted. Use normal thread controls to stop a turn or remove a queued message. Archiving pauses follow-ups. Deleting a thread removes its Bot settings and unlinks the conversation; this isn't a guarantee of physical erasure of all model history.

The Bots 2.0 service removes the old recurring check-in. Upgrading clears its prompt and interval without submitting it or creating an automation. Existing one-time follow-ups and separate bb Automations are unaffected. The `schedule` and `nextAt` profile fields are gone; `bb bots update` rejects `schedule`.

## Tool access

New Bots and older profiles without tool settings start with all nine toolsets
enabled. Existing saved switches are preserved. Under **Info → Bot → Edit bot**,
choose **Enable all** or toggle individual tools, then **Save**. To disable shell
and delegation from the CLI, run
`bb bots update <thread> '{"capabilities":{"shell":false,"subagents":false}}'`.
**Enabled tools run with the same access as bb harness.** There is no
additional approval step for a machine command, file operation, SDK call,
browser, plugin tool or delegation, including in a background job or
follow-up. Machines still enforce their own limits. A tool that
requires user input can still ask for it. The separate Bot settings tool
still confirms profile changes.

The bb SDK is the harness's normal owner-level SDK, including mutations and
deletes, not a read-only view. The switches control which tools are offered,
not a sandbox: shell, SDK, browser scripts, plugins and delegated threads can
have overlapping access. Only use a Bot for work you trust with that access.
Disabling a tool does not cancel work in progress. Browser Automation requires
the corresponding plugin and a full-access machine.

Subagents creates a visible bb harness child, which can have broader permissions
than the Bot. Delegation starts that child's work and model usage without a separate approval. Results arrive in the same Bot
conversation via bb parent notifications. Follow the child in the thread list.
Bot settings and follow-ups are independent of the Pi document holding recent
delegation IDs. Bots do not automatically run extra verification passes.

## Scope

Web search depends on your account. In-chat changes to the title, pinned notes, goal or pause state require confirmation.

The server plugin consumes `HarnessAgents` from `@get-bb/plugins/bb-harness` with the 1.0 plugin API. The harness owns the model sessions and Pi storage, and Bots owns the profile service, scheduler and UI. The plugin's [skill](skills/bots/SKILL.md) covers the CLI and service methods.

## Prompt caching

The policy stays fixed within a tool mode. Switching modes, changing model-visible tool schemas, or compacting can reset the prefix. Title, persona, notes and goal are independently updated [harness prompt sections](../bb-harness/README.md#keep-the-prefix-stable).
The UTC time travels with each new input, not in the system prefix. Old messages
keep their original time. A change to a note does not erase it from prior turns.
