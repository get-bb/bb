# Do Code

Do Code's backend (`../../do-code/`) as a bb next app. The platform starts it, signs people in,
and calls it with a caller token; Do Code decides the rest as it always has.

- `app.json`: the backend's start command, the settings it is given (`DOCODE_*`, the model keys,
  Daytona's and Modal's), and ten seconds to drain when it is stopped.
- `api.json`: the catalog (`app.bb.docode`), made from Do Code's contracts by `pnpm build`
  (`scripts/catalog.ts`, `src/catalog.ts`). Every operation is private: they are shaped for Do
  Code's own page, which this app serves. `src/api.ts` lists which of Do Code's operations are
  served so far; the page refuses the others itself, saying "This is not available here yet."
- `src/main.ts`: one handler for every operation. The member the platform vouched for becomes Do
  Code's caller; a thread's events go out on the `thread` topic, keyed by its id, and what one
  member's open pages are told about the workspace on the `member` topic, keyed by their id. Who
  may follow a thread is asked of Do Code each time (`keys: "ask"`). Its publishes wait until
  the platform has checked its health once, so that a page told to read again is not answered
  502 by a backend that is not called yet.
- `dist/`: the page, Do Code's web app (`../../do-code/apps/web`), built by `pnpm build` for
  `/apps/do-code/` and copied here without its source maps (`scripts/frontend.ts`). Not kept in
  git.

It runs Do Code's TypeScript as it is, with `node --experimental-transform-types`.

## The page's way in

A page subscribes, then reads: it subscribes to `thread/<id>`, calls `threads.state`, and
applies only the events after the ones that answer holds. A frame's handler is not told an
event's platform `position`, so every event on a thread's topic carries a `seq` of the backend's
own, increasing, and `threads.state` says the `seq` it is at: the page applies the events with a
larger one (`do-code/packages/client/src/page/topics.ts`). An event too large to publish, or one
that could not be, arrives as `{ "type": "reread" }`: read `threads.state` again, and apply from
there.

While a thread is busy and has said nothing for a second, its topic says `{ "type": "alive" }`.
The platform does not tell a page that the backend went away; a page that hears nothing on a busy
thread for a few seconds takes it as gone and says Do Code is reconnecting, without asking (a call
to a backend that is down is answered 502, which a browser prints as an error). A backend that
starts again publishes `reread` on each thread's topic, and the page reads the thread whole.

## Tests

`pnpm test` here starts a real platform (the platform's own test helpers) with this app in it:
two members and one thread, an event too large to publish, the backend killed in the middle of a
reply, and the three refusals. Do Code's own tests are `pnpm check:do-code` at the top; the page
on this backend, in three browsers, is `do-code/apps/web/test/frame/join.test.ts`, run by `pnpm
check:do-code-web`.
