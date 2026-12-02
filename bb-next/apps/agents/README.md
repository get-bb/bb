# Agents

A backend with no frontend: threads with a plain chat agent in them, served as the API
`app.bb.agents`. Other apps (agents-ui first) use it from the catalog, [api.json](api.json), which
`pnpm build` writes from [src/api.ts](src/api.ts).

## The API

Permissions `read` and `write`, both granted to members. Everything is public.

| Operation | Permission | Input | Output |
|---|---|---|---|
| `threads.list` | read | `{ before?, limit? (1..100, 50) }` | `{ threads, next? }`, most recently updated first |
| `threads.get` | read | `{ thread }` | a thread, or `UnknownThread` |
| `messages.list` | read | `{ thread, before? (a seq), limit? (1..200, 50) }` | `{ messages }` in ascending `seq`: the last `limit`, or the last `limit` before `before` |
| `threads.create` | write | `{ title? (<= 200), requestId }` | a thread |
| `messages.send` | write | `{ thread, text (1..20000), requestId }` | `{ message }`, or `UnknownThread` |

A thread is `{ id, title, createdBy: { id, name }, createdAt, updatedAt, messages, state }`, with
`state` `working` while the agent is writing or has messages waiting. A thread made without a
title has the title `""` until its first message, whose start becomes the title.

A message is `{ id, thread, seq, author, text, state, rev, createdAt }`: `author` is
`{ kind: "member", id, name }` (always the caller who sent it) or `{ kind: "agent" }`, `state` is
`writing`, `done` or `failed`, and `rev` goes up by one at every change.

`requestId` (8 to 100 characters, made by the client) makes a mutation safe to retry: the same
member sending the same `requestId` to the same operation gets what the first one made, also
when the two arrive together.

Topics, both with the `read` permission:

- `thread`, keyed by thread id. `message` `{ message, cut? }`: a message is new, or changed as a
  whole; replace yours when `rev` is higher. `cut` is set when the text was too long for one
  event (64 KB) and has been shortened: read the message again. `text` `{ id, rev, text }`: a
  piece was added to the end of message `id`; append it if `rev` is one more than yours, ignore it
  if lower, read again if higher.
- `threads`. `changed` `{ thread }`: a thread is new, or its header changed.

Subscribe first, then read the page, then apply the events: nothing is missed or doubled.

## How it works

- `src/store.ts`: `agents.sqlite` under `BB_DATA_DIR`, the index every call reads. A page is a
  range of the `(thread, seq)` index, so its cost does not grow with the thread.
- `src/agent.ts`: one pi-durable harness (`pi.sqlite`), one pi conversation per thread. A member's
  message is a pi input of kind `bb.message` whose data names the author, with the message id as
  pi's `requestId`. The reply is mirrored from pi's `pi.live` document as it is written.
- `src/live.ts`: publishing through the platform, in order per topic.
- The model: Anthropic through pi when `ANTHROPIC_API_KEY` is set (`BB_AGENTS_MODEL`, default
  `claude-sonnet-5-5`); otherwise an echo model that answers "You said: <text>", four characters
  every 40 ms.

## Run and test

The platform starts it: put this folder in the platform's apps folder (`BB_NEXT_APPS`). The tests
start a real platform with no UI:

```
BB_NEXT_TEST_PORT=20600 pnpm test
```
