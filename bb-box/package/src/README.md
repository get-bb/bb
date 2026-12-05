# bb box

A workspace for a team and its agents, run by one command on your own computer. It comes with
two apps:

- **Do Code**, a coding agent that lives on the server. Its threads are shared by everyone in the
  workspace, and each reply is seen as it is written.
- **Machines**, the computers Do Code's threads run commands on. The server's own computer is
  one of them from the start: the owner's threads run commands there, as the user who started
  bb box, in that user's home. A member pairs a computer of their own from Machines' page.
  Started with `BB_MACHINES_SERVER_COMPUTER=0`, the server's computer is not one of them (see
  below).

## Start it

You need Node 24 or newer, and the package's tarball:

```
npx --yes --package=./bb-box-<version>.tgz bb-box
```

or `npm install ./bb-box-<version>.tgz` and then `npx bb-box`. It prints:

```
bb box platform at http://127.0.0.1:4500 (data in /home/you/.bb-box)
Open http://127.0.0.1:4500/setup/<token> to make the owner's account.
```

Open the setup link to make the first account, the owner's; it is printed at every start until
then. To invite someone, open Settings and create an invitation link under Members. It works
once. Ctrl-C stops bb box and every app it started.

With no model, Do Code's echo model answers `You said: ...`. Sign in to a real one in Do Code's
settings (Models), or start bb box with `OPENROUTER_API_KEY` set.

## The data folder

Everything is kept in `~/.bb-box`, or the folder `BB_BOX_DATA` names: the accounts, the key that
signs sign-ins, which apps are installed and which version of each is live, each app's own data
in `apps/<app>/`, and the versions of apps the owner installed in `versions/<app>/<n>/`. Back up that folder to back up the
workspace. One bb box runs per folder: a second start on the same folder is refused, and names
the port of the one running.

## Ports

bb box listens on `127.0.0.1:4500`; `--port <n>` (or `PORT`) changes it. Each app's backend
takes a free port above it, also on `127.0.0.1` only. A port in use is refused with a sentence.

## Reaching it from elsewhere

bb box listens on this computer only. To let others in, put an address in front of it, for
example `tailscale serve 4500`, or a reverse proxy, and start bb box with:

- `BB_BOX_URL=https://<that address>`: the address people open. Links it prints and sends use
  it. Use https: on plain http on a name that is not this computer's, browsers hold some
  things back.
- `BB_BOX_TRUST_PROXY=1`: the proxy, on this computer, puts each caller's address last in
  `X-Forwarded-For` (`tailscale serve`, Caddy and nginx do). bb box then counts each caller
  by that address: its limits on sign-in attempts, on open connections, and on asking to pair
  a computer. Without it, every caller behind the proxy counts as one.
- `BB_BOX_HOSTS`: more host names to answer to, comma-separated, if people use more than one.

## Signing in with GitHub

People can sign in with GitHub as well as with an email and password. Who may make an account
does not change: the setup link makes the owner's, an invitation link a member's, and a GitHub
account with neither is refused.

1. On GitHub, open Settings, Developer settings, OAuth Apps, and choose New OAuth App. (An
   organisation's own OAuth Apps work the same.)
2. Homepage URL: your `BB_BOX_URL`. Authorization callback URL:
   `<BB_BOX_URL>/shell/auth/callback/github`, for example
   `https://bb.example.com/shell/auth/callback/github`. bb box prints it as it starts.
3. Register it, then generate a client secret.
4. Start bb box with `BB_BOX_GITHUB_CLIENT_ID` and `BB_BOX_GITHUB_CLIENT_SECRET` set, both of
   them; one alone is refused. Apps and builds are never given either.

An OAuth app sends people back to one address only, so each server needs its own app, and
GitHub sign-in works from `BB_BOX_URL`, not from a name in `BB_BOX_HOSTS`. Someone who already
has a password account here, with the same email as their GitHub account, signs in with the
password and connects GitHub in Settings: accounts are never joined because their emails match.
A GitHub account with no verified email cannot make an account here, but can be connected to
one.

## Running no commands on this computer

Where agents' commands should not run on the computer bb box runs on (a server that also runs
something else), start bb box with `BB_MACHINES_SERVER_COMPUTER=0`. Machines then makes no
computer of it and starts no program here; everyone, the owner included, pairs a computer of
their own from Machines' page, and until they have one Do Code's threads answer in words and say
so. On a bb box that already had this computer, it stays listed, turned off: nothing runs there,
and what was left running there is stopped as bb box starts. Started again without the setting
(or with `1`), it is the same computer as before. Any other value is refused, and Machines does
not start until it is fixed.

## Running it as a service

Install it (`npm install ./bb-box-<version>.tgz`) and have systemd or launchd run
`node_modules/.bin/bb-box`, not `npx`: stopping `npx` leaves the server running.

`bb-box --help` lists every setting.
