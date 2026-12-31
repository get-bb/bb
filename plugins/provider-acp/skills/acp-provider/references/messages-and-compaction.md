# Messages during a turn, and compaction

## Steering a running turn

Some agents take a message inside the running prompt, and their work keeps
going:

- Agents that advertise `_session/steering` (`_meta.steering.supported` in the
  initialize result): claude-agent-acp, codex-acp, OpenCode 2.2.7+, omp 18.13+.
- Grok Build, through `x.ai/interject`. The registry's `grok-build` gets the
  `grok` dialect from its ID.
- fx 0.0.18+ (`agentCapabilities._meta.fx.steering`), text only.

A custom agent can set `dialect` to `grok` or `fx` itself.

With any other agent, such as Antigravity:

- **A message that must not interrupt** (a bb notice, or `bb thread tell` from
  another agent's thread) waits for the running prompt to end, and becomes the
  next prompt in the same turn.
- **A person's steer** (the composer, or `bb thread tell --mode steer`) cancels
  the running prompt and becomes the next one. The cancel waits for running tool
  calls to finish, except Antigravity's `schedule` timer, which only waits. If
  the prompt ends first, nothing is cancelled. An agent waiting on an approval
  or question is cancelled at once. A follow-up prompt gets two seconds to start
  before a steer may cancel it.

A cancel only ever hits the prompt that was running when the steer was sent.
Messages waiting for the next prompt are sent together as one prompt, in order.
A message with other settings, or one that starts with a slash command, gets its
own prompt and waits for the ones before it to finish.

A steer that changes the model, reasoning level, permission mode, or another
setting always cancels and resends, because a running prompt can't switch.

## Compaction

`bb thread compact` works with OpenCode, Grok Build, and Antigravity. fx answers
`/compact` with a summary but keeps the context, so bb doesn't offer it. Check
the agent's capabilities before a provider-specific recovery.

bb shows a compaction row when an agent reports one in either of these ways:

- The ACP `compaction_update` session update. bb sends
  `clientCapabilities.session.compaction: {}` at `initialize`. `completed` marks
  the context compacted; `failed` or `cancelled` shows the agent's error. bb
  doesn't show `compaction_summary_chunk` content.
- A vendor extension: a `<namespace>/compaction` key in session update `_meta`
  (OpenCode 2.x's `opencode/compaction`), or a top-level
  `_<namespace>/compaction` notification (Devin's `_cognition.ai/compaction`),
  with a `status` of `started`, `in_progress`, `completed`, `failed`, or
  `cancelled`. Without a compaction ID, bb treats each run from start to a final
  status as one compaction.

During bb's own `/compact`, a `failed` or `cancelled` update sets the turn's
result, and a late report counts as part of the same compaction. An agent that
reports it only in text or a `think` tool call shows as that text or a thought.
