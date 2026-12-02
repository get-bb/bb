# bb next

A workspace for a team and its agents, run by one command on your own computer. A workspace is a
set of apps: each app is a backend with a declared API and, if it has one, a frontend shown in
the workspace's page. Apps use each other's public APIs, and every call carries who made it. This
first version has one app, Agents (threads with a chat agent, shared by everyone in the
workspace), and its UI. It is not published; the name `bb-next` is a stand-in.

## Run it

You need Node 24 or newer and the package's tarball (`pnpm pack:package` below makes it):

```
npx --yes --package=./bb-next-0.1.0.tgz bb-next
```

or `npm install ./bb-next-0.1.0.tgz` and then `npx bb-next`. It prints:

```
bb next platform at http://127.0.0.1:4500 (data in /home/you/.bb-next)
Open http://127.0.0.1:4500/setup/<token> to make the owner's account.
```

- **The setup link** makes the first account, the owner's. It is printed at every start until
  then.
- **Invite someone**: open Settings, create an invitation link under Members and send it; they
  open it and make their account. The owner can remove a member, which ends everything they have open at once; their page
  says "You were removed from <workspace>."
  It listens on `127.0.0.1` only. For others to reach it, put an address in front of it (say,
  `tailscale serve 4500`) and start it with `BB_NEXT_URL=https://<that address>` and
  `BB_NEXT_TRUST_PROXY=1`: the proxy puts each caller's address last in `X-Forwarded-For`, and
  the setting tells the platform to count open-route callers by it rather than all as the proxy.
  Use https: on plain http on a name that is not loopback, browsers hold some things back, and
  the platform says so as it starts.
- **Agents**: open Agents, start a thread, send a message. Everyone sees the thread and the
  reply as it is written. With no model key, an echo model answers `You said: ...`.
- **A real model**: start it with `ANTHROPIC_API_KEY` set, and Agents answers with Claude
  (`BB_AGENTS_MODEL` picks one; the default is `claude-sonnet-5-5`).
- **The data** is in `~/.bb-next` (`BB_NEXT_DATA` moves it): accounts, the signing key, and each
  app's own data in `apps/<app>/`. There are no migrations yet: if a later version cannot read
  the Agents data, it says which folder to delete and stops.
- **The port** is 4500; `--port <n>`, `--port=<n>` or `PORT` changes it. A port in use is
  refused with a sentence.
- **A data folder it cannot use** (a file where the folder should be, a folder it cannot write
  to, a damaged `platform.sqlite`, `agents.sqlite` or signing key) is one sentence naming the
  file and what to do, and exit code 1.
- **One copy per data folder**: a second start on the same folder is refused with a sentence
  that names the port of the one running.
- **Ctrl-C** stops it and every app backend it started.
- **Under a service manager** (systemd, launchd), run the installed command,
  `node_modules/.bin/bb-next`, not `npx`: stopping `npx`'s own process leaves the server running.
- `bb-next --help` lists the rest.

## Work on it

This folder is a pnpm workspace of its own, apart from the repository's root workspace, with its
own lockfile. It needs Node 24 and pnpm 11. Run pnpm only from inside this folder.

```
pnpm install
pnpm check            # oxfmt check, oxlint, typecheck, build, tests (about 3 minutes)
pnpm check:package    # packs the package, installs it with npm outside the repository, and
                      # runs its tests and the two-person browser test against it (about 40 s)
pnpm pack:package     # writes package/bb-next-0.1.0.tgz
pnpm format           # oxfmt, in place
```

Ports: `pnpm check` takes sixty from `BB_NEXT_TEST_PORT` (default 20900), and
`pnpm check:package` the thirty after them (20960 to 20989), so two checkouts can run at once on
different bases.

From source, without packing: `pnpm build`, then `pnpm start` in `platform/` (it runs the
TypeScript directly, with `hello` beside the two bundled apps).

| Folder | What |
|---|---|
| [platform/](platform/) | Sign-in, members, running apps, the router, events, the shell |
| [apps/agents/](apps/agents/) | Backend only: threads and a chat agent on pi-durable, a public API |
| [apps/agents-ui/](apps/agents-ui/) | Frontend only: uses the Agents API |
| [apps/hello/](apps/hello/) | The proof app the platform's tests use; not in the package |
| [packages/app-kit/](packages/app-kit/) | For apps in TypeScript: declare an API, check identity, typed calls and events |
| [package/](package/) | The npm package: how it is built, and its tests |
| [spikes/](spikes/) | Experiments that answer one question each |

The package's name is in one place, `package/package.json`; its command is the same name.

- [docs/design.md](docs/design.md): the rule, the API format, what each thing becomes, prior art
- [docs/layers.md](docs/layers.md): the layers of one workspace, and two workspaces side by side
- [docs/platform-vs-apps.md](docs/platform-vs-apps.md): what the platform owns and what apps own
- [docs/slice-1.md](docs/slice-1.md): the first slice, what it is and what it proved
- [docs/protocol/](docs/protocol/): the contract between the platform and apps, in four pages

The repository's root `oxfmt` check skips this folder, which has its own `.oxfmtrc.json`.
Markdown is left out of the format check.
