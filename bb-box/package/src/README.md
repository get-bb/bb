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
  by that address: its limits on sign-in attempts, on open connections, on asking to pair
  a computer, and on MCP clients signing in. Without it, every caller behind the proxy counts as one.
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

## Connecting an MCP client

bb box is an MCP server at `<BB_BOX_URL>/mcp`: an agent there finds and calls every app's
public API with three tools. Give that address to the client; it signs in with OAuth, and bb
box opens a page that asks the person to approve it. Approved, it can do what that person can do
here, through the apps' APIs, and nothing else (not the apps' pages, not git), until they end it
in Settings, MCP clients. Each time a client asks, the person is asked again. Settings shows
the address to copy.

- **Claude Code:** `claude mcp add --transport http bb <BB_BOX_URL>/mcp`, then `/mcp` in Claude
  Code, choose it, and Authenticate. Its browser opens the page.
- **Claude on the web, desktop and phone:** Settings, Connectors, Add custom connector, with the
  address. Leave the client id and secret empty.
- **Cursor:** in `~/.cursor/mcp.json` (or the project's `.cursor/mcp.json`),
  `{ "mcpServers": { "bb": { "url": "<BB_BOX_URL>/mcp" } } }`, then Connect beside it in
  Cursor's settings.
- **ChatGPT:** with developer mode on (Settings, Apps, Advanced settings), create an app with
  the address and OAuth.
- **Anything else** that speaks MCP over HTTP with the authorization the specification
  describes (revision 2025-06-18 or later), or with no sign-in at all: a token made in
  Settings, Tokens, sent as `Authorization: Bearer <token>`.

What it needs from the way bb box is reached:

- **The public address.** Sign-in works on `BB_BOX_URL` only, which must be https (or a
  loopback address, for trying it on one computer): every address the client is given is on it,
  not on a name in `BB_BOX_HOSTS`.
- **Reachable from the internet, for Claude and ChatGPT.** Claude on the web and desktop and
  ChatGPT call bb box from their own servers, not from the person's computer: a bb box only on a
  home network or a tailnet works with Claude Code, Cursor and the like, not with those.
- **Behind Cloudflare** (or another proxy in front of the one on this computer): let
  `/.well-known/*`, `/oauth/*` and `/mcp` through without a challenge (Bot Fight Mode, Under
  Attack mode, a WAF rule or Access that asks for a browser), since Anthropic's and OpenAI's
  servers call them and cannot answer one. Do not cache them. Pass each caller's address on:
  the proxy here sets `X-Forwarded-For` from Cloudflare's `CF-Connecting-IP` (Caddy:
  `header_up X-Forwarded-For {client_ip}` with Cloudflare's ranges as `trusted_proxies`), and
  bb box runs with `BB_BOX_TRUST_PROXY=1`. Without it, every caller counts as Cloudflare's
  address in the limits on registering clients and on the token endpoint, and one busy client
  holds up the rest.

`BB_BOX_MCP_ACCESS_SECONDS` sets how long the access token a client is given lives (an hour by
default); it refreshes on its own. Its approval ends after 90 days without use. A refresh token
is spent when it is turned in; the same one again within half a minute is still answered (a
client whose answer was lost, or two of its processes at once), and later than that ends the
approval. `BB_BOX_MCP_REFRESH_GRACE_SECONDS` changes the half minute; 0 ends it on any second use.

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
