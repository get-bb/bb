# Do Code, carried into bb next

Do Code is a coding agent that lives on a server. Its backend and its web app are being ported
onto bb next as one app (the plan: `plan-backend.md` beside the port's briefs; the decisions: `docs/do-code-port.md`,
on branch `bb-next` from `97993e4e31`). This folder is that backend and that web app, carried from Do Code's own repository at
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
| `apps/web` | The web app, Do Code's UI, built to run in bb next's sandboxed frame (`/apps/do-code/`) |
| `packages/client` | The page's client: its stores, and its link to the backend through app-kit |
| `packages/shared` | Code the web app shares with what it renders: markdown, models, previews |

## Run it

From `bb-next/`:

```
pnpm check:do-code                                  # build the daemon, type-check, test
pnpm check:do-code-web                              # the web app: types, tests, and in a frame
pnpm --filter @do-code/daemon build                 # the daemon, once, for the server below
PORT=20390 DOCODE_DATA_DIR=/tmp/do-code-data pnpm --filter @do-code/app-server start
```

`pnpm check` type-checks Do Code with the rest of bb next (`pnpm typecheck`, a few seconds) and
lints and formats it, but does not run its tests: they take about two and a half minutes, and
some run git with HOME set to a scratch folder. `pnpm check:do-code` runs them (`check.ts` says
how).

`pnpm check:do-code-web` (`check-web.ts`) type-checks the web app, packages/client and
packages/shared, runs their unit and component tests, then opens the built app from a real
platform's shell in Chromium, Firefox and WebKit (`apps/web/test/frame`, port 20290). About a
minute and a half.

## Where it came from

The backend comes from bb-durable, which takes parts from durable-computer and from bb (MIT). The
web app and the two packages beside it come from T3 Code (MIT), changed in Do Code.
`LICENSE` and `THIRD_PARTY_NOTICES.md` here cover what is carried.
