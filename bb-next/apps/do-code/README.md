# Do Code

Do Code's backend (`../../do-code/`) as a bb next app. The platform starts it, signs people in,
and calls it with a caller token; Do Code decides the rest as it always has.

- `app.json`: the backend's start command, the settings it is given (`DOCODE_*`, the model keys,
  Daytona's and Modal's), and ten seconds to drain when it is stopped.
- `api.json`: the catalog (`app.bb.docode`), made from Do Code's contracts by `pnpm build`
  (`scripts/catalog.ts`, `src/catalog.ts`). Every operation is private: they are shaped for Do
  Code's own page, which this app serves. `src/api.ts` lists which of Do Code's operations are
  served so far.
- `src/main.ts`: one handler for every operation. The member the platform vouched for becomes Do
  Code's caller; a thread's events go out on the `thread` topic, keyed by its id, and what one
  member's open pages are told about the workspace on the `member` topic, keyed by their id. Who
  may follow a thread is asked of Do Code each time (`keys: "ask"`).
- `frontend/`: a page that says the real one is coming (the web app is being carried in
  separately).

It runs Do Code's TypeScript as it is, with `node --experimental-transform-types`.

## The page's way in

A page subscribes, then reads: it subscribes to `thread/<id>`, calls `threads.state`, and
applies only the events after the `position` that answer names (all of them, where it is null).
An event too large to publish, or one that could not be, arrives as `{ "type": "reread" }`: read
`threads.state` again, and apply from its new position.

## Tests

`pnpm test` here starts a real platform (the platform's own test helpers) with this app in it:
two members and one thread, an event too large to publish, the backend killed in the middle of a
reply, and the three refusals. Do Code's own tests are `pnpm check:do-code` at the top.
