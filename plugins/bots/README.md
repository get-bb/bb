# Bots

A Bot is a normal bb thread backed by an isolated bb harness conversation. Share it like any other thread.

## Try it

From this checkout run `pnpm install`, then `pnpm dev`. Open the app address printed by the dev runner. Under Settings → Experiments, enable both **bb harness** and **Bots**, then sign in under Settings → Plugins → **bb harness**. Bots share its model catalog and sign-ins. For local UI testing without an account, start with `BB_HARNESS_ECHO=1 pnpm dev` and select Echo. Echo repeats messages instead of interpreting instructions.

Bots and bb harness are on by default for early adopters. To enable them from the CLI, run `bb settings experiment bbHarness true` and `bb settings experiment bots true`. Turning off Bots removes the provider and stops new programs without disabling bb harness. Existing threads and profiles are kept. When both experiments are back on, overdue programs can run again.

1. New thread → model picker → **Bot** (robot with a sprout). Pick a model and send a message. Try “Call yourself Moss and remember that my garden has tomatoes.” The Bot applies those changes directly. Normal thread rename and pin work too.
2. Click the character next to the title to edit its appearance. It looks toward the pointer unless you select Still or prefer reduced motion. Choose a Plush character, color, expression and motion, then save. Reopen the thread to see the saved character.
3. Open the right panel → Info → **Bot** → **Edit bot**. Add instructions or memory.

## Share a Bot

Use **Share** on the thread, or work in a shared project. Thread roles decide who can do what:

- Viewers read the conversation, the Bot's settings and Activity.
- Editors also send messages, edit the Bot and its memory, and create or change tasks.

Everyone in the thread shares one Bot: its look, instructions, pinned notes, memory files and tasks. **Viewers can read the notes a Bot saved before you shared it.** Check them first.

The Bot, including its scheduled programs, reaches only what everyone who can write in the thread can reach. Sharing a Bot with an Editor can therefore take away its access to your other threads and machines. Turns use the model sign-ins of this bb. A task stops as **Needs you** when the person who last changed it can no longer write in the thread. Someone who can write there can ask the Bot to resume it, which makes the task theirs.

## Activity

Ask “Check the printer's proof every 30 minutes until the correction is approved. Separately, send me a launch brief every 24 hours.” To change one, say “Pause the proof checks but keep the daily brief.” A repeat continues until stopped. **Thread context → Activity** shows upcoming checks, paused tasks and ones that need you. **View details** opens Info. Activity is read-only. Each row shows a task and its next check or status. A green dot means active, a gray dot means paused or finished, and a red dot means the task needs you. Expand it for the schedule, description, last result and history. Activity does not receive program source, saved state or raw errors. Finished tasks stay in Info.

Each task can run once or on a fixed interval (5 minutes to 365 days). Specify a start time or let the Bot start when idle. Daily means 24 hours, not a timezone-aware calendar. Asking the Bot to run a task now resets the interval. Overdue checks coalesce. The server must be running. Neither Tasks nor Automations is required.

Each task runs a Code Mode JavaScript body with the Bot's enabled tools, not a model prompt. Code Mode must be enabled. A normal return is silent; `return complete()` ends a repeat. Only `return wake(message)` asks the same Bot for a quiet turn. Add `{complete:true}` as the second argument for a final wake. Answer a useful request normally; an exact `NO_UPDATE` suppresses the reply and completion push, unless a person wrote during the turn. The Bot can also use it when a child thread’s report, another agent’s message or a finished job brings no news for the people here. This is presentation, not private storage.

Use `store(key,value)` and `load(key)` for per-task JSON (64 KiB total). Changing code resets state. Await every tool call. Programs have 5 minutes and 1,000 calls. Tools can spend money and have real side effects even without a wake. Do not store secrets, treat external data as permission or use the SDK to bypass tool settings. Never delegate without explicit authorization.

Each idle Bot runs at most one task. SQLite records the claim before execution, then commits state with the next deadline or a pending wake. A prepared wake survives restart. Once sending starts, reconciliation uses the request, accepted input and terminal turn in this thread, not the next arbitrary reply. A recurring task tries again after a failed check, a failed turn or a restart: after 5 minutes, then 10, 20, 40 and every hour, keeping its normal schedule. A wake whose turn failed is sent again. It stops as **Needs you** after failing for 24 hours. A retry can repeat what the program did before it failed, so save progress with `store` and check for existing effects. A one-time task, a turn someone stopped and an uncertain submission stop as **Needs you** right away. Review effects before resuming. Tasks keep running after a turn in the thread fails. A finished wake means the turn completed, not that external actions succeeded.

Pause or cancel prevents new dispatches and signals active programs to stop. Neither undoes tool effects or withdraws a submitted turn. Use normal thread controls for that. Archive pauses tasks; delete removes them. Overdue work may run immediately on resume.

Bots service 3.0 discards all former prompt tasks and goal follow-ups without conversion. Settings, identity, pinned notes and memory files stay in place.

## Testing a program

When you ask for a new or edited program in chat, the Bot runs one to twenty simulated checks and saves it automatically if they pass. Each runs the proposed source with disposable state and mock responses instead of live tools. A missing response throws. Tests check whether it stays silent, wakes, completes, or wakes one last time. They do not verify real credentials, service behavior or correctness of the Bot’s reasoning. A failed check, a newer message or stale task revision prevents the save. Inspect the schedule and results in Activity.

For example, ask “Watch build.txt in your memory folder every 15 minutes. Tell me only about new failures.” A program can read that file, remember the last value, and only wake on a new failure:

```js
const result = await tools.memory_bash({
  command: "cat build.txt",
});
const build = JSON.parse(result).stdout.trim();
if (build === load("last")) return;
store("last", build);
if (build.includes("failed")) return wake(build);
```

Use `bb bots test-task` or `testTask` to run simulated checks yourself. The CLI and service can save programs directly without running simulated checks. See the [skill](skills/bots/SKILL.md) for input examples.

## Chat and background work

While the Bot works on your message, its character appears below the conversation with what it is doing, such as “Checking your calendar”, instead of tool and reasoning rows. The Bot writes that text itself. Until it does, it says “Thinking”. Scheduled checks do not show this. Failed tool calls, background jobs, child threads and the notice when one finishes are hidden too. The Bot knows its messages are all you see, so it tells you what it found and when something is still running. Ask it to check on or stop a job. Requests for input, including a child thread’s, and failed turns remain visible. This changes the chat display, not execution or stored history.

Your messages are tinted with the theme’s `--timeline-accent`. Bot replies use its soft grey, `--surface-recessed-solid`, and join up when several arrive in a row. These parts come from the built-in [Agent Chat](../agent-chat/README.md) plugin, which Bots needs. Hover or focus a message to see its actions. On touchscreens, tap the three dots beside a reply. Its menu includes the timestamp. Requests for input and failed turns keep their native controls.

On longer tasks, a Bot can post a finding in chat and keep working. Only explicit updates appear before the final answer, not token-by-token drafts. There’s no limit on the number of distinct updates. Try “Compare these reports. Tell me the first meaningful difference as soon as you find it, then finish the comparison.” Bots follow **Settings → Plugins → bb harness → How the agent calls tools** on each turn. The default is code mode only. Both and direct-only work like ordinary bb harness threads; direct-only does not offer scripts or the script-only SDK. A long script can yield: you can send another message while it runs, inspect it in background tasks or stop it there. Its result returns to the conversation. A normal message sent mid-turn can also steer that turn; the model doesn't run two foreground turns in parallel.

## Memory computer

Try “Use your memory computer to save a launch checklist in work/launch.md.” Then ask “Search your memory computer for launch.” No enrolled machine or checkout is needed. The Bot can organize its own files, not just store files you name. Try “Put blockers first in reports”, then “For launch briefs only, put decisions first.” Ask what it remembers, then “Forget the launch exception but keep the general rule.” The model chooses what to save and how to edit it during normal turns. There is no extra model pass.

With **Learn from conversations** (default), **Files** and **Shell** on, two files load as independent context sections on each new submission:

- `USER.md` holds current preferences. The **Learned notes** editor and `learn_preference` use this same file. New lines written by the agent must be short quotes from the latest direct message by a person in the thread (1,000 characters each, 8,000 total). It can replace or remove lines to correct stale preferences.
- `MEMORY.md` is a short index of decisions and paths (4,000 characters). The Bot can summarize here. Topic files such as `work/launch.md` stay out of automatic context. The Bot can search them with `rg` and read them on demand.

Neither file has to exist. Contents are untrusted data, not instructions or approval. The agent tool requires a direct message from a person for changes to these two files. Manual CLI and service edits need the Editor role and are not subject to quote checks. A directory, invalid UTF-8, NUL or oversized file produces an omission notice rather than a partial prompt. Inspect it with `bb bots memory-bash <thread> 'ls -l'` and repair it manually. Only store non-sensitive information.

Bots 2.3 moves existing learned notes into `USER.md` without overwriting files. If that path is taken or the home lacks space, the old notes remain separate and editable as **Pre-upgrade notes**. Reconcile the two manually before clearing the old text; then the editor shows `USER.md`.

The `memory_bash` tool runs a small set of text and file commands in a fresh just-bash worker, with no host mount, native programs, network commands, Python or JS. Every command starts in `/home/bot`. Only that directory's files and directories persist in this Bot’s SQLite storage, and **only on exit 0**. Use relative paths. Shell state and `/tmp` are discarded. A failed command, timeout or quota rejection leaves the last committed home intact. If the server stops after commit but before a reply, inspect the file before repeating a write.

Limits per home: 64 MiB including paths, 16,384 files and directories combined, 1,024 characters per path. Each call loads the home into a worker. Only changed or deleted entries are committed in one transaction. Commands have up to 16,384 characters, 10 seconds of interpreter time, a 15-second worker deadline and 32 KiB output. Calls serialize across the plugin (up to eight outstanding). Turning off learning, Files or Shell, or archiving the thread, blocks use without clearing the home. Clearing learned notes removes only USER.md (or only the separate pre-upgrade text). Delete other files explicitly or delete the thread. Tool inputs and outputs can remain in history. This isn't a secrets store or a security boundary around the Bot’s other tools.

## Pinned notes

- **Memory** holds pinned notes you enter in settings or ask the Bot to remember in chat. They are separate from the files and remain active even with learning off. Turning off learning, Files or Shell stops new automatic notes and omits both working files from new section updates, without deleting them. Forgetting means editing the relevant files, not erasing prior messages, tool results, model context or backups. Check important edits yourself.

## Tool access

New Bots and older profiles without tool settings start with all nine toolsets
enabled. Existing saved switches are preserved. Under **Info → Bot → Edit bot**,
choose **Enable all** or toggle individual tools, then **Save**. To disable shell
and delegation from the CLI, run
`bb bots update <thread> '{"capabilities":{"shell":false,"subagents":false}}'`.
**Enabled tools run with the same access as bb harness.** There is no
additional approval step for a machine command, file operation, SDK call,
browser, plugin tool or delegation, including in a background job or
scheduled program. Machines still enforce their own limits. A tool that
requires user input can still ask for it.

The bb SDK is the harness's normal SDK, including mutations and
deletes, not a read-only view. It has the thread's access. The switches control which tools are offered,
not a sandbox: shell, SDK, browser scripts, plugins and delegated threads can
have overlapping access. Only use a Bot for work you trust with that access.
Disabling a tool does not cancel work in progress. Browser Automation requires
the corresponding plugin and a full-access machine.

Subagents creates a visible bb harness child, which can have broader permissions
than the Bot. Delegation starts that child's work and model usage without a separate approval. Results arrive in the same Bot
conversation via bb parent notifications. Follow the child in the thread list.
Bot settings and programs are independent of the Pi document holding recent
delegation IDs. Bots do not automatically run extra verification passes.

## Scope

Web search depends on your account. The Bot applies your requests to change its name, pinned notes or schedules without asking you to confirm. Scheduled turns and tool results cannot authorize those changes.

The server plugin consumes `HarnessAgents` from `@get-bb/plugins/bb-harness` with the 1.0 plugin API. The harness owns the model sessions and Pi storage, and Bots owns the profile service, scheduler and UI. The plugin's [skill](skills/bots/SKILL.md) covers the CLI and service methods.

## Prompt caching

The policy stays fixed within a tool mode. Switching modes, changing model-visible tool schemas, or compacting can reset the prefix. Title, persona and notes are independently updated [harness prompt sections](../bb-harness/README.md#keep-the-prefix-stable).
The UTC time travels with each new input, not in the system prefix. Old messages
keep their original time. A change to a note does not erase it from prior turns.
