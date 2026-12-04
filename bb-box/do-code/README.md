# Do Code, carried into bb box

Do Code is a coding agent that lives on a server. Its backend and its web app are being ported
onto bb box as one app (the plan: `plan-backend.md` beside the port's briefs; the decisions:
`docs/do-code-port.md`). This folder is that backend and that web app, carried from Do Code's
own repository at
`f3861796` with `git archive`, and kept as workspace packages under their own `@do-code/*` names
so that no import changed. The bb box app that serves it is `apps/do-code`.

| Folder                                   | What                                                                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/protocol`                      | Do Code's types, shared by the server and the daemon                                                                                           |
| `packages/plugin`                        | The kernel the features are written against: contracts, realms, hooks, slots, documents                                                        |
| `packages/runtime`                       | One actor (its own SQLite, an alarm, blobs, sockets) per thread, store (the server's, and each person's own) and computer                      |
| `packages/server`                        | The adapter the bb box app calls (`deployment.ts`), the thread's actor (pi-durable) and what it publishes, the stores' actor, the app database |
| `packages/sandbox`, `packages/computers` | Machines: the interface and its providers; the link to a daemon                                                                                |
| `apps/daemon`                            | The daemon: the machine's side of every connector                                                                                              |
| `apps/server`                            | Tests of machines through a real HTTP server their daemons dial: the routes that become the app's open and raw routes in later slices          |
| `plugins`                                | Every feature, each written against the kernel                                                                                                 |
| `apps/web`                               | The web app, Do Code's UI, built to run in bb box's sandboxed frame (`/apps/do-code/`)                                                         |
| `packages/client`                        | The page's client: its stores, and its link to the backend through app-kit                                                                     |
| `packages/shared`                        | Code the web app shares with what it renders: markdown, models, previews                                                                       |

## Run it

From `bb-box/`:

```
pnpm check:do-code                                  # build the daemon, type-check, test
pnpm check:do-code-web                              # the web app: types, tests, and in a frame
pnpm build && pnpm --filter @bb-box/platform start   # bb box, Do Code among its apps
```

`pnpm check` type-checks Do Code with the rest of bb box (`pnpm typecheck`, a few seconds),
lints and formats it, and runs `apps/do-code`'s tests, which go through a real platform. It
does not run the tests in this folder: they take about two and a half minutes, and some run git
with HOME set to a scratch folder. `pnpm check:do-code` runs them (`check.ts` says how). They call
the backend as the platform's adapter is called (`@do-code/server/testing`), by a member the test
names.

`pnpm check:do-code-web` (`check-web.ts`) type-checks the web app, packages/client and
packages/shared, runs their unit and component tests, then opens the built app from a real
platform's shell in Chromium, Firefox and WebKit (`apps/web/test/frame`): alone, with no backend
(port 20290), and on its real backend, `apps/do-code` with the echo model, where two members work
in one thread and the backend is killed in the middle of a reply (port 20292).

## Where it came from

The backend comes from bb-durable, which takes parts from durable-computer and from bb (MIT). The
web app and the two packages beside it come from T3 Code (MIT), changed in Do Code.
`LICENSE` and `THIRD_PARTY_NOTICES.md` here cover what is carried.
