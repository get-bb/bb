# Do Code

Do Code's backend (`../../do-code/`) as a bb box app. The platform starts it, signs people in,
and calls it with a caller token; Do Code decides the rest as it always has.

- `app.json`: the backend's start command, the settings it is given (`DOCODE_*`, the model keys,
  Daytona's and Modal's), and ten seconds to drain when it is stopped.
- `api.json`: the catalog (`app.bb.docode`), made from Do Code's contracts by `pnpm build`
  (`scripts/catalog.ts`, `src/catalog.ts`). Every operation is private: they are shaped for Do
  Code's own page, which this app serves. `src/api.ts` lists which of Do Code's operations are
  served so far; the page refuses the others itself, saying "This is not available here yet."
- `src/main.ts`: one handler for every operation. The member the platform vouched for becomes Do
  Code's caller; a thread's events go out on the `thread` topic, keyed by its id, and what one
  member's open pages are told about the threads on the `member` topic, keyed by their id. Who
  may follow a thread is asked of Do Code each time (`keys: "ask"`). Its publishes wait until
  the platform has checked its health once, so that a page told to read again is not answered
  502 by a backend that is not called yet.
- `dist/`: the page, Do Code's web app (`../../do-code/apps/web`), built by `pnpm build` for
  `/apps/do-code/` and copied here without its source maps (`scripts/frontend.ts`). Not kept in
  git.

It runs Do Code's TypeScript as it is, with `node --experimental-transform-types`.

## The page's way in

A page subscribes, then reads: it subscribes to `thread/<id>`, then calls `threads.state`. A
frame's handler is not told an event's platform `position`, so every item on a thread's topic
carries where it stands, `at: { generation, seq }`, numbered by the backend, and `threads.state`
says the mark it is as of. The page places each item with `placeThreadItem` (in
`@do-code/protocol`): one the state holds is skipped, the next is applied, and a gap, a new
generation or a `{ "type": "reread" }` (an event too large to publish, or one that could not be)
reads `threads.state` again (`do-code/packages/client/src/page/topics.ts`). A read answered
`Unavailable` (the thread's publisher is starting) is made again in a moment. The member's topic
says `reread` when events for a person were dropped: the page lists the threads again.

A frame has no storage of its own, so what the page kept in `localStorage` (drafts, the prompt
stash, its own settings and layout) it keeps here: `users.kept` reads every key of the person's
(or those named), and `users.keep` writes one string, or forgets it with `null`. The last write
wins, as in `localStorage`. Each write is numbered (`revision`, rising for each person) and told
to that person's own pages on their `member` topic as `{ "type": "live", "name": "users.kept",
"value": { "key", "revision" } }`, so another page of theirs reads the key again; the page that
wrote it knows its number. At most 256 KB a value, 4 MB and 500 keys a person; a member the
platform removed loses theirs.

While a thread is busy and has said nothing for a second, its topic says `{ "type": "alive" }`,
with the mark of the last item numbered; it takes no number and is never placed. The platform
does not tell a page that the backend went away; a page that hears nothing on a busy thread for
3.5 s takes it as gone and says Do Code is reconnecting, without asking (a call to a backend that
is down is answered 502, which a browser prints as an error). A backend that starts again
publishes `reread` on each thread's topic, and the page reads the thread whole. It publishes
nothing until the platform has asked for its health: before then the platform does not route
calls to it, and a page that read on its word would be answered 502.

## Tests

`pnpm test` here starts a real platform (the platform's own test helpers) with this app in it:
two members and one thread, an event too large to publish, the backend killed in the middle of a
reply, a collaborator taken out of a private thread, the three refusals, model sign-ins, a thread
renamed, titled again, pinned, archived, restored, deleted, made private and shared again, each
member's own row, older messages, the queue, a thread that settles by itself, and what a page
keeps across a reload. Do Code's own tests are `pnpm check:do-code` at the top; the page
on this backend, in three browsers, is `do-code/apps/web/test/frame/join.test.ts`, run by `pnpm
check:do-code-web`.
