# Bots

A Bot is a normal bb thread backed by an isolated bb harness conversation. This first version is for a single-owner bb, not a shared server.

## Try it

From this checkout run `pnpm install`, then `pnpm dev`. Open the app address printed by the dev runner. Use Settings → Experiments → **bb harness**, then sign in under Settings → Plugins → **bb harness**. Bots share its model catalog and sign-ins. For local UI testing without an account, start with `BB_HARNESS_ECHO=1 pnpm dev` and select Echo. Echo repeats messages instead of interpreting instructions.

1. New thread → model picker → **Bot** (robot with a sprout). Pick a model and send a message. Try “Call yourself Moss and remember that my garden has tomatoes.” Confirm any proposed changes. Normal thread rename and pin work too.
2. Click the little character next to the title. Choose a Plush character, color, expression and motion, then save. Reopen the thread to see the saved character.
3. Open the right panel → Info → **Bot** → **Edit bot**. Add instructions or memory, or enable one recurring prompt. To test quickly with Echo, use one minute and “Check on the garden.” Leave the server running. A check normally appears within 15 seconds of its due time. Pause or remove it when done.

## Chat and background work

The answer appears when the turn finishes, not token by token. Expand **Working** or **Worked** to inspect the steps. Approvals, failures and running background jobs remain available outside that disclosure. Bots can run tools directly or combine them in a codemode script. A long script can yield: you can send another message while it runs, inspect it in background tasks or stop it there. Its result returns to the conversation. A normal message sent mid-turn can also steer that turn; the model doesn't run two foreground turns in parallel.

## Memory and scheduled work

- **Memory** holds notes you enter or confirm in chat. **Learn from conversations** is on by default. The model can save a lasting preference without confirmation, as a single-line quote from the latest owner message (1,000 characters per quote, 8,000 total). Review or clear **Learned notes** and save. Turning learning off stops new automatic notes and omits the saved list from new profile updates, but does not delete it. Don't share secrets; the model decides what's worth keeping, and clearing notes doesn't erase earlier conversation history.
- **Ongoing goal** lets the Bot plan up to three one-time follow-ups, one pending at a time, from five minutes to 30 days ahead. Changing the goal resets the allowance and cancels its pending follow-up. A goal alone doesn't start a turn. Message the Bot to let it plan, or set a one-time follow-up yourself. Owner-set times don't spend the automatic allowance. The recurring check is independent.
- **Quiet check-ins** is on by default. A scheduled prompt goes to the model without a chat bubble. Useful findings, reminders and blockers should get a normal answer. An exact `NO_UPDATE` answer to a quiet check without a steer produces no answer bubble or completion push. Activity, usage, approvals and failures can still appear. This is presentation, not private storage. Turn quiet off to see every scheduled prompt and response, especially with Echo, which doesn't interpret the quiet instruction.

Checks use the **same conversation** and consume model usage. The scheduler defers busy bots, coalesces missed checks, and claims an occurrence in SQLite before submitting. A racing message queues instead of interrupting the bot. If submission throws, the schedule pauses rather than retrying that occurrence. A crash after a claim can skip a check. “Submitted” and “Queued” describe delivery to bb, not successful model completion.

Pause prevents new checks, not work already submitted. Use normal thread controls to stop a turn or remove a queued message. Archiving pauses the schedule. Deleting a thread removes its Bot settings and unlinks the conversation; this isn't a guarantee of physical erasure of all model history.

## Tool access

New Bots and older profiles without tool settings start with all nine toolsets
enabled. Existing saved switches are preserved. Under **Info → Bot → Edit bot**,
choose **Enable all** or toggle individual tools, then **Save**. To disable shell
and delegation from the CLI, run
`bb bots update <thread> '{"capabilities":{"shell":false,"subagents":false}}'`.
The bb SDK tool reads selected project and thread data, including output and
background tasks. It cannot change bb settings or run arbitrary services.
Each privileged call requires confirmation with the proposed arguments, even
inside scripts or scheduled work. Search, SDK self/help and local script/job
management do not prompt. Deny or stop unexpected
requests. Disable a tool to prevent future calls; already started work may
continue. To discover machine names, enable Machines alongside Files or Shell.
Browser Automation requires the corresponding plugin and a full-access machine.
Browser scripts are trusted JavaScript on that machine, not sandboxed page code.

Subagents creates a visible bb harness child, which can have broader permissions
than the Bot. Approving delegation authorizes that child's work and usage,
not just a single tool call inside the child. Results arrive in the same Bot
conversation via bb parent notifications. Follow the child in the thread list.
Bot settings and schedules are independent of the Pi document holding recent
delegation IDs. Bots do not automatically run extra verification passes.

## Scope

Web search depends on your account. In-chat changes to the title, pinned notes, goal, recurring check or pause state require confirmation. Intervals are in minutes, not calendar rules.

The server plugin consumes `HarnessAgents` from `@get-bb/plugins/bb-harness` with the 1.0 plugin API. The harness owns the model sessions and Pi storage, and Bots owns the profile service, scheduler and UI. The plugin's [skill](skills/bots/SKILL.md) covers the CLI and service methods.

## Prompt caching

The policy stays fixed. Changes to enabled tools or installed plugin schemas may reset the provider cache. Title, persona, notes, goal and recurring
check are independently updated [harness prompt sections](../bb-harness/README.md#keep-the-prefix-stable).
The UTC time travels with each new input, not in the system prefix. Old messages
keep their original time. A change to a note does not erase it from prior turns.
