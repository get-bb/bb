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
| `threads.create` | write | `{ title? (<= 200), requestId }` | a thread, or `RequestIdReused` |
| `messages.send` | write | `{ thread, text (1..20000), requestId }` | `{ message }`, or `UnknownThread`, or `RequestIdReused` |

A thread is `{ id, title, createdBy: { id, name }, createdAt, updatedAt, messages, state }`, with
`state` `working` while the agent is writing or has messages waiting. A thread made without a
title has the title `""` until its first message, whose start becomes the title.

A message is `{ id, thread, seq, author, text, state, rev, createdAt, requestId? }`: `author` is
`{ kind: "member", id, name }` (always the caller who sent it) or `{ kind: "agent" }`, `state` is
`writing`, `done` or `failed`, and `rev` goes up by one at every change. A member's message
carries the `requestId` it was sent with, so a sender whose answer was lost can match it on the
topic; the agent's has none.

`requestId` (8 to 100 characters, made by the client) makes a mutation safe to retry. The same
member sending the same `requestId` with the same input to the same operation lands once, also
when the two arrive together, and every retry is answered with what the first made **as it is
now** (a thread with its current title and count, a message as stored). The same `requestId`
with other input (another thread or text for a send, another title for a create) is
`RequestIdReused`, and nothing is made.

`messages.send` answers once the message is stored: from then on it is accepted, and the agent
answers it. A reply the agent cannot make (the model fails, or sends nothing for
`BB_AGENTS_IDLE_MS`, 120000 by default) ends `failed`, and the next message is answered.

Topics, both with the `read` permission:

- `thread`, keyed by thread id. `message` `{ message, cut? }`: a message is new, or changed as a
  whole; replace yours when `rev` is higher. `cut` is set when the text was too long for one
  event (64 KB) and has been shortened: read that message again (`messages.list` with
  `before: seq + 1, limit: 1`) and take its text **even when its `rev` is the same as yours**.
  `text` `{ id, seq, rev, text }`: a piece was added to the end of message `id` (at `seq`);
  append it if `rev` is one more than yours, ignore it if lower, read the message again if
  higher or if you do not have it. Pieces may be left out (when publishing fails or falls
  behind); the next event for that message is then the whole message. A message's last state
  is always published, retried until the platform takes it, also across a restart.
- `threads`. `changed` `{ thread }`: a thread is new, or its header changed.

Subscribe first, then read the page, then apply the events: nothing is missed or doubled.

## How it works

- `src/store.ts`: `agents.sqlite` under `BB_DATA_DIR`, the index every call reads. A page is a
  range of the `(thread, seq)` index, so its cost does not grow with the thread. There are no
  migrations: a file whose tables or columns are not this layout's is refused at start, with a
  sentence saying to delete its folder.
- `src/agent.ts`: one pi-durable harness (`pi.sqlite`), one pi conversation per thread. A member's
  message is a pi input of kind `bb.message` whose data names the author, with the message id as
  pi's `requestId`; the model is given it as `{"from": name, "text": text}` in JSON, so no text
  can pass for another member speaking. The thread's worker is the only way into pi: it hands over the oldest
  unanswered message, mirrors its reply from pi's `pi.live` document as it is written, and only
  then takes the next. A failed worker starts again after a growing delay; at start, threads
  left with work are taken up a few at a time, once the backend answers. If pi's harness ends
  after a storage error, the backend exits 1 and the platform starts it again.
- `src/live.ts`: publishing through the platform, in order per topic, each publish with a
  deadline. Final states and `changed` are marked in the store until published, and the store is
  the backlog: anything that fails, a publish or the store itself, is tried again later from the
  marks. In memory there is at most a few addresses' worth of events (16 addresses sent to at
  once, 100 events each) and a wake-up per waiting thread. Stopping aborts what is on the wire and
  waits for it; what is still marked goes out at the next start.
- The model: Anthropic through pi when `ANTHROPIC_API_KEY` is set (`BB_AGENTS_MODEL`, default
  `claude-sonnet-5-5`); otherwise an echo model that answers "You said: <text>", four characters
  every 40 ms.

Durability: `agents.sqlite` is written with `synchronous = full`, `pi.sqlite` with chord's
`NORMAL`, so after a power loss (a process crash loses neither) pi can be a commit behind the
store. A message pi lost that the store still has unanswered is handed to pi again at start and
answered; an exchange the store already has as answered stays in the thread, but the model may
not see it from then on.

## Run and test

The platform starts it: put this folder in the platform's apps folder (`BB_NEXT_APPS`). The tests
start a real platform with no UI:

```
BB_NEXT_TEST_PORT=20600 pnpm test
```
