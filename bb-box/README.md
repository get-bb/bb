# bb box

A workspace for a team, run by one command on your own computer. Apps run on the server,
declare their APIs, and can show a page in the workspace. Calls carry who made them.
The package comes with **Machines**, where members connect computers and choose who can use
them. The tarball is published to the [bb-box-main prerelease](https://github.com/get-bb/bb/releases/tag/bb-box-main),
not to npm.

## Run it

You need Node 24 or newer and the package's tarball (`pnpm pack:package` below makes it):

```
npx --yes --package=./bb-box-0.1.0.tgz bb-box
```

or `npm install ./bb-box-0.1.0.tgz` and then `npx bb-box`. It prints:

```
bb box platform at http://127.0.0.1:4500 (data in /home/you/.bb-box)
Open http://127.0.0.1:4500/setup/<token> to make the owner's account.
```

- **The setup link** makes the first account, the owner's. It is printed at every start until
  then.
- **Invite someone**: open Settings, create an invitation link under Members and send it; they
  open it and make their account. The owner can remove a member, which ends everything they have open at once; their page
  says "You were removed from <workspace>."
  It listens on `127.0.0.1` only. For others to reach it, put an address in front of it (say,
  `tailscale serve 4500`) and start it with `BB_BOX_URL=https://<that address>` and
  `BB_BOX_TRUST_PROXY=1`: the proxy puts each caller's address last in `X-Forwarded-For`, and
  the setting tells the platform to count callers by it (open routes, sign-in attempts) rather
  than all as the proxy.
  `BB_BOX_OPEN_PER_ADDRESS` (default 50) is how many open-route requests and WebSockets one
  address may hold open at once: raise it when many daemons dial from one address (every
  sandbox's daemon on this machine dials from loopback, and so does everyone behind a proxy
  without `BB_BOX_TRUST_PROXY`).
  Use https: on plain http on a name that is not loopback, browsers hold some things back, and
  the platform says so as it starts.
- **Sign in with GitHub**: start it with `BB_BOX_GITHUB_CLIENT_ID` and
  `BB_BOX_GITHUB_CLIENT_SECRET` of a GitHub OAuth app whose callback is
  `<BB_BOX_URL>/shell/auth/callback/github` (one app per server: it has one callback). The
  setup link and invitations still decide who gets in; the package's README has the steps.
- **Machines**: open Machines from the rail to see the server's computer, connect another,
  or share one with others in the workspace.
- **The data** is in `~/.bb-box` (`BB_BOX_DATA` moves it): accounts, the signing key, each
  app's own data in `apps/<app>/`, and the versions of apps the owner installed in
  `versions/<app>/<n>/`.
- **Apps**: the owner can replace, roll back or remove Machines, and install other apps from
  Settings, Apps. `BB_BOX_APPS` names a folder of apps to use instead of the package's.
- **The port** is 4500; `--port <n>`, `--port=<n>` or `PORT` changes it. A port in use is
  refused with a sentence.
- **A data folder it cannot use** (a file where the folder should be, a folder it cannot write
  to, a damaged `platform.sqlite` or signing key) is one sentence naming the
  file and what to do, and exit code 1.
- **One copy per data folder**: a second start on the same folder is refused with a sentence
  that names the port of the one running.
- **Ctrl-C** stops it and every app backend it started.
- **Under a service manager** (systemd, launchd), run the installed command,
  `node_modules/.bin/bb-box`, not `npx`: stopping `npx`'s own process leaves the server running.
- `bb-box --help` lists the rest.

## Work on it

This folder is a pnpm workspace of its own, apart from the repository's root workspace, with its
own lockfile. It needs Node 24 and pnpm 12. Run pnpm only from inside this folder.

```
pnpm install
pnpm check            # oxfmt check, oxlint, typecheck, build, tests (about 3 minutes)
pnpm check:package    # installs the tarball outside the repo and tests the installed command
                      # and Machines, including two people using it from their browsers
pnpm check:all        # builds once and runs both suites
pnpm pack:package     # writes package/bb-box-0.1.0.tgz
pnpm format           # oxfmt, in place
```

Ports: `pnpm check` takes sixty from `BB_BOX_TEST_PORT` (default 20900), and
`pnpm check:package` the thirty after them (20960 to 20989), so two checkouts can run at once on
different bases.

From source, without packing: `pnpm build`, then `pnpm start` in `platform/` (it runs the
TypeScript directly, with Machines and the Hello test app).

| Folder                                 | What                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [platform/](platform/)                 | Sign-in, members, running apps, the router, events, the shell                                        |
| [apps/machines/](apps/machines/)       | Connect and share computers                                                                          |
| [apps/hello/](apps/hello/)             | The proof app the platform's tests use; not in the package                                           |
| [packages/app-kit/](packages/app-kit/) | For apps in TypeScript: declare an API, check identity, typed calls and events                       |
| [packages/ui/](packages/ui/)           | bb box's look for a page, the shell's and every app's: Astryx set up once, and the pieces they share |
| [package/](package/)                   | The npm package: how it is built, and its tests                                                      |
| [spikes/](spikes/)                     | Experiments that answer one question each                                                            |

The package's name is in one place, `package/package.json`; its command is the same name.

- [docs/design.md](docs/design.md): the rule, the API format, what each thing becomes, prior art
- [docs/layers.md](docs/layers.md): the layers of one workspace, and two workspaces side by side
- [docs/platform-vs-apps.md](docs/platform-vs-apps.md): what the platform owns and what apps own
- [docs/slice-1.md](docs/slice-1.md): the first slice, what it is and what it proved
- [docs/protocol/](docs/protocol/): the contract between the platform and apps, in four pages
- [docs/app-page.md](docs/app-page.md): an app's page, with `@bb-box/ui` and app-kit's React hooks
- [docs/what-is-left.md](docs/what-is-left.md): what bb box does not do yet, against the plan
- [docs/installing-apps.md](docs/installing-apps.md): how the set of apps changes while it runs, and the steps to build it
- [docs/restyle.md](docs/restyle.md): the restyle, bb box in the look of BB (the brief now)

This folder follows the repository's formatting: the same `oxfmt` version and options as the
root (80 columns, Markdown included), so the root's format check and `pnpm format:check` here
agree. Its `.oxfmtrc.json` repeats the root's options and adds this folder's generated files.
