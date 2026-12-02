# bb next

A new architecture for bb, started beside the current one. A workspace is a server with a set of
apps; an app is a backend with a declared API and an optional frontend; apps use each other's
public APIs, and agents are one more caller of them. Agents itself is the first app.

This folder holds the design, the plan for the first slice, and what is built of it so far: the
platform with sign-in and one app end to end ([platform/](platform/)), the kit apps are written
with ([packages/app-kit/](packages/app-kit/)), and the `hello` proof app ([apps/hello/](apps/hello/)).

- [docs/design.md](docs/design.md): the rule, the API format, what each thing becomes, prior art
- [docs/layers.md](docs/layers.md): the layers of one workspace, and two workspaces side by side
- [docs/platform-vs-apps.md](docs/platform-vs-apps.md): what the platform owns and what apps own,
  with a six-app example
- [docs/slice-1.md](docs/slice-1.md): the first slice, a shared thread signed in end to end
- [docs/protocol/](docs/protocol/): the contract between the platform and apps, in four pages

Planned layout:

```
platform/          sign-in, members, app host, API router, shell
apps/agents/       backend only: threads and agents on pi-durable, a public API
apps/agents-ui/    frontend only: uses the Agents public API
packages/app-kit/  for apps written in TypeScript: declare an API, verify identity, typed client
e2e/               the two-browser test
spikes/            throwaway experiments that answer one question each
```

## Working here

This folder is a pnpm workspace of its own, apart from the repository's root workspace, with its
own lockfile. It needs Node 24 and pnpm 11. Run pnpm only from inside this folder.

```
pnpm install
pnpm check    # oxfmt check, oxlint, typecheck, build, tests
pnpm format   # oxfmt, in place
```

The repository's root `oxfmt` check skips this folder, which has its own `.oxfmtrc.json`.
Markdown is left out of the format check.
