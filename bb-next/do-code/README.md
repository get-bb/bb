# Do Code's backend, carried into bb next

Do Code is a coding agent that lives on a server. Its backend is being ported onto bb next as one
app (the plan: `plan-backend.md` beside the port's briefs; the decisions: `docs/do-code-port.md`,
on branch `bb-next` from `97993e4e31`). This folder is that backend, carried from Do Code's own repository at
`f3861796` with `git archive`, and kept as workspace packages under their own `@do-code/*` names
so that no import changed.

| Folder | What |
|---|---|
| `packages/protocol` | Do Code's types, shared by the server and the daemon |
| `packages/plugin` | The kernel the features are written against: contracts, realms, hooks, slots, documents |
| `packages/runtime` | One actor (its own SQLite, an alarm, blobs, sockets) per thread, workspace and computer |
| `packages/server` | The gateway, the thread's actor (pi-durable), the workspace's actor, the app database |
| `packages/sandbox`, `packages/computers` | Machines: the interface and its providers; the link to a daemon |
| `apps/daemon` | The daemon: the machine's side of every connector |
| `apps/server` | Do Code's own Node server, kept to prove the backend still runs until the bb next app does |
| `plugins` | Every feature, each written against the kernel |

## Run it

From `bb-next/`:

```
pnpm check:do-code                                  # build the daemon, type-check, test
pnpm --filter @do-code/daemon build                 # the daemon, once, for the server below
PORT=20390 DOCODE_DATA_DIR=/tmp/do-code-data pnpm --filter @do-code/app-server start
```

`pnpm check` type-checks Do Code with the rest of bb next (`pnpm typecheck`, a few seconds) and
lints and formats it, but does not run its tests: they take about two and a half minutes, and
some run git with HOME set to a scratch folder. `pnpm check:do-code` runs them (`check.ts` says
how).

## Where it came from

The backend comes from bb-durable, which takes parts from durable-computer and from bb (MIT).
`LICENSE` and `THIRD_PARTY_NOTICES.md` here cover what is carried.
