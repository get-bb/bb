# AGENTS.md for bb box

bb box is a new architecture for bb, built beside the current one. These rules cover everything
under `bb-box/`, and replace the repository's root rules where they differ.

## Read for the task

Start with `README.md`. Then:

- **Any design question**: `docs/design.md`, and `docs/platform-vs-apps.md` for what belongs where.
- **Anything between the platform and an app**: the page for it in `docs/protocol/`. These pages
  are the contract. If code has to differ from one, change the page in the same commit and say why
  in the message.
- **How something looks**: `docs/restyle.md`, the current brief.
- **Installing, building or deploying apps**: `docs/installing-apps.md`, the brief before it.
- **Testing and gates**: `docs/checks.md`.

## Scope

- **Stay inside `bb-box/`.** The one exception is a root ignore list, when a root-wide check would
  otherwise fail on this folder.
- **Build only what the brief asks for.** The "left out" table in `docs/slice-1.md` still lists
  things not to build unless a later brief takes one up. Don't grow a stand-in.
- **Write it fresh.** Read bb box and agent-server for reference. Copy a piece only when the work
  needs it and copying is plainly simpler.

## Architecture

- **TypeScript on Node 24**, with Effect inside the platform and Machines.
- **Effect stops at three edges.** The protocol and manifest are plain JSON over HTTP,
  `packages/app-kit` shows app authors no Effect type, and frontends don't use Effect.
- **No native modules, no Docker.** SQLite is Node's own `node:sqlite`, and one command starts
  everything.
- **One origin, one port.** App frontends are sandboxed frames that keep nothing in the browser
  (`docs/protocol/4-frames.md`).
- **Platform or app?** The platform owns what must be the same for every app: who you are, what you
  may do, running apps, routing and checking calls, the shell. If Notes would still work without
  it, it is an app.

## Working

- A step is done when something runs, a test proves it, and `pnpm check` passes. Run
  `pnpm check:package` too when the package changes. Browser tests run in Chromium unless
  `BB_BOX_ENGINES` names others.
- After merging, run both suites in every engine, as "Remote gates" in `docs/checks.md` says. Keep
  boundary checks in Chromium and in each engine that applies.
- One commit per step, on the branch the work was given. Never push, and never touch `main`.
- Format with oxfmt, never prettier.
- In anything a person reads, UI or prose: plain words, no "·" separators, minimal UI.
- A spike lives in `spikes/<name>/`, with a README that gives the question, how to run it, and the
  answer.
