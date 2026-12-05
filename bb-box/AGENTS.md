# AGENTS.md for bb box

This folder is a new architecture for bb, built beside the current one. The rules here apply to
everything under `bb-box/` and replace the repository's root rules where they differ.

## Read first

`README.md`, `docs/design.md`, `docs/slice-1.md`, then the four pages in `docs/protocol/`. The
protocol pages are the contract between the platform and apps. If code has to differ from a page,
change the page in the same commit and say why in the commit message.

## What holds

- **Stay inside `bb-box/`.** Nothing else in this repository is touched, except a root ignore
  list when a root-wide check would otherwise fail on this folder.
- **Build only what the brief asks for.** The first pass was `docs/slice-1.md`; its "left out"
  table is still a list of things not to build unless a later brief takes one up. The brief
  now is `docs/restyle.md` (bb box in the look of BB); the one before it was
  `docs/installing-apps.md`. A stand-in is a stand-in: do not grow it.
- **Written fresh.** bb box and agent-server are references to read, not code to carry over. Copy
  a piece only when this slice needs it and copying is plainly simpler than writing it.
- **TypeScript on Node 24.** Effect inside the platform, and inside each app split out of Agents
  (Agents' carried backend stays as it is).
- **Effect stops at three edges.** The protocol and the manifest are plain JSON over HTTP.
  `packages/app-kit` shows plain TypeScript to an app's author, with no Effect type in its public
  surface. Frontends do not use Effect.
- **No native modules, no Docker.** SQLite is Node's own `node:sqlite`. The whole thing must
  start with one command.
- **One origin, one port.** App frontends are sandboxed frames (`docs/protocol/4-frames.md`).
  They keep nothing in the browser.
- **Platform or app?** The platform owns what must be the same for every app: who you are, what
  you may do, running apps, routing and checking calls, the shell. Everything else is an app. If
  Notes would still work without it, it is not platform (`docs/platform-vs-apps.md`).

## Working

- Every step in `docs/slice-1.md` ends with something that runs and a test that proves it. A step
  is not done until its "how we know" passes and `pnpm check` passes.
- The checks: `pnpm check`, `pnpm check:package`, `pnpm check:agents` and
  `pnpm check:agents-web`. Their browser tests run in the engines `BB_BOX_ENGINES` names, a
  comma list (`chromium`, `chromium,webkit`); unset, Chromium. After merging, run all four
  suites with `BBX_POST_MERGE=1 gate.sh ...` (locally, `BB_BOX_EXTENDED=1 BB_BOX_ENGINES=chromium,firefox,webkit pnpm check:all`). Keep every boundary assertion in both
  the blocking Chromium run and each applicable engine of the post-merge matrix. A suite's
  engines run side by side, one file per engine (`enginePort` for a fixed port per engine).
- One commit per step, on the branch the work was given. Never push, and never touch `main`.
- Format with oxfmt, never prettier.
- In anything a person reads, UI or prose: plain words, no "·" separators, minimal UI.
- A spike lives in `spikes/<name>/` with a README that states the question, how to run it, and
  the answer found.
