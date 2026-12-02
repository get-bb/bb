# Do Code's backend, carried into bb next

Do Code is a coding agent that lives on a server. Its backend is being ported onto bb next as one
app (the plan: `plan-backend.md` beside the port's briefs; the decisions:
`docs/do-code-port.md`). This folder is that backend, carried from Do Code's own repository at
`f3861796` with `git archive`, and kept as workspace packages under their own `@do-code/*` names
so that no import changed. The bb next app that serves it is `apps/do-code`.

| Folder | What |
|---|---|
| `packages/protocol` | Do Code's types, shared by the server and the daemon |
| `packages/plugin` | The kernel the features are written against: contracts, realms, hooks, slots, documents |
| `packages/runtime` | One actor (its own SQLite, an alarm, blobs, sockets) per thread, workspace and computer |
| `packages/server` | The adapter the bb next app calls (`deployment.ts`), the thread's actor (pi-durable) and what it publishes, the workspace's actor, the app database |
| `packages/sandbox`, `packages/computers` | Machines: the interface and its providers; the link to a daemon |
| `apps/daemon` | The daemon: the machine's side of every connector |
| `apps/server` | Tests of machines through a real HTTP server their daemons dial: the routes that become the app's open and raw routes in later slices |
| `plugins` | Every feature, each written against the kernel |

## Run it

From `bb-next/`:

```
pnpm check:do-code                                  # build the daemon, type-check, test
pnpm build && pnpm --filter @bb-next/platform start   # bb next, Do Code among its apps
```

`pnpm check` type-checks Do Code with the rest of bb next (`pnpm typecheck`, a few seconds),
lints and formats it, and runs `apps/do-code`'s tests, which go through a real platform. It
does not run the tests in this folder: they take about two and a half minutes, and some run git
with HOME set to a scratch folder. `pnpm check:do-code` runs them (`check.ts` says how). They call
the backend as the platform's adapter is called (`@do-code/server/testing`), by a member the test
names.

## Where it came from

The backend comes from bb-durable, which takes parts from durable-computer and from bb (MIT).
`LICENSE` and `THIRD_PARTY_NOTICES.md` here cover what is carried.
