# The platform

One Node process, written in Effect: sign-up and sign-in (Better Auth on `node:sqlite`), the one
workspace and its members, the apps (each app's backend run as a child process, its frontend
served in a sandboxed frame), the router every call passes through, and the shell page. The
contract with apps is `../docs/protocol/`.

## Start it

From `bb-box/`:

```
pnpm install
pnpm build                 # the shell, and every app's frontend and catalog
cd platform
pnpm start                 # http://127.0.0.1:4500
pnpm start --port 20950    # another port
```

On a start with no owner it prints a setup address (`/setup/<token>`): open it to make the
owner's account. After that, people join with an invitation link the owner makes. A bad setting,
a data directory another platform is using or one it cannot use (a file, not writable, a damaged
`platform.sqlite`, `signing-key.json` or `auth-secret`), or a port in use is one sentence and
exit code 1. The same code, built, is in the npm package
(`../package/`).

## Settings

| Setting          | How                                                                                                                                                                                                      | Default                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Data directory   | `BB_BOX_DATA`                                                                                                                                                                                            | `~/.bb-box`                                      |
| Port             | `--port <n>`, else `PORT`                                                                                                                                                                                | `4500`, on `127.0.0.1` only                      |
| Public address   | `BB_BOX_URL`                                                                                                                                                                                             | `http://127.0.0.1:<port>`                        |
| More host names  | `BB_BOX_HOSTS`, comma-separated                                                                                                                                                                          | none                                             |
| A proxy in front | `BB_BOX_TRUST_PROXY=1`: every request comes through a proxy on this machine that puts the caller's address last in `X-Forwarded-For` (`tailscale serve`, Caddy, nginx with `$proxy_add_x_forwarded_for`) | `0`: the connection's address counts             |
| Apps             | `BB_BOX_APPS`, a folder of app folders                                                                                                                                                                   | `bb-box/apps/`; in the package, its bundled apps |
| A build's time   | `BB_BOX_BUILD_SECONDS`: how long the build of an app's version may take in all (protocol page 1, "Building on the box")                                                                                  | `600`                                            |
| GitHub sign-in   | `BB_BOX_GITHUB_CLIENT_ID` and `BB_BOX_GITHUB_CLIENT_SECRET`, both or neither: a GitHub OAuth app's (below, "Signing in with GitHub")                                                                     | off                                              |

- The public address is the `iss` of every token, and its scheme decides whether the session
  cookie is `Secure`. Backends always reach the platform at `http://127.0.0.1:<port>`.
- The platform answers only to the loopback names on its port, the public address's host and
  the names in `BB_BOX_HOSTS` (say, a tailnet name behind `tailscale serve`). Anything else is
  refused, so a page on another name that resolves here gets nothing.
- A public address on plain http with a name that is not loopback is warned about at start:
  browsers do not treat it as a secure context, so passwords travel unencrypted and a tab an app
  opens stays in its sandbox (docs/protocol/4-frames.md).
- Bounds: 1,000 events, 4 MB or five minutes kept per topic address, quiet addresses forgotten
  each minute; a keep-alive every 10 seconds; a connection with more than 512 KB unsent is closed;
  100 subscriptions per connection; 20 event connections and 100 raw connections per sign-in; an
  event at most 64 KB; an operation call's body at most 256 KB (or its own `maxInputBytes`, up to
  2 MB), any other 64 KB; an open route's body at most 1 MB (or its own `maxBodyBytes`, up to
  64 MB, streamed through), 50 open-route requests and WebSockets
  open at once per remote address (an IPv6 address counts as its /64) and 200 in a burst (20 a
  second after), 256 open at once from every address together and 10,000 addresses
  remembered; every body in within 30
  seconds (an ndjson publish: a line every 30 seconds; an open route over 1 MB: a byte every 30
  seconds, 10 minutes in all); input checked in at most 500,000 steps; 10
  sign-in attempts a minute per address and email, and 10 starts of a sign-in with GitHub a
  minute per address.
- Nothing a request contains may stop the platform: the front door's handlers, and every
  callback they leave, run inside one boundary (`shield` in `src/live/front.ts`) that logs and
  ends that request.
- The data directory (0700) holds `platform.sqlite` (people, sessions, invitations),
  `auth-secret`, `signing-key.json` (the Ed25519 key that signs tokens), the setup token's hash
  while there is no owner, and `apps/<app-id>/` for each backend's own data.
- Each backend gets a free port above the platform's own and the environment of page 2: the
  platform's own variables for it, the few every program needs, and from the platform's
  environment only its own `BB_<APP>_...` and what its manifest names in `backend.env`. Its
  output is printed with its id in front. A backend that exits is started again, waiting longer
  after each quick failure. When the platform stops, each backend gets `SIGTERM` and the time its
  manifest asks for (`backend.stopSeconds`, 3 seconds unless it asks, at most 60) before
  `SIGKILL`; the platform says whom it is waiting for, and a second Ctrl-C stops them at once.
  The supervisor leads the process group its backend runs in, so the platform knows the group
  before the backend starts: a supervisor that stops answering cannot leave it running (two
  seconds past its time, the platform kills the group itself), and one that dies takes it along
  before the backend is started again.

## Signing in with GitHub

With `BB_BOX_GITHUB_CLIENT_ID` and `BB_BOX_GITHUB_CLIENT_SECRET` set (one alone is refused at
start), the sign-in card has "Continue with GitHub", and the start prints the callback address
to give GitHub: `<BB_BOX_URL>/shell/auth/callback/github`.

- **Who gets in** is decided by `admit` in `src/gate.ts`, as for a password: with the setup link
  the first person becomes the owner, with an invitation a member (the invitation is spent), and
  with neither a GitHub account nobody here has is refused with the sentence a sign-up without
  an invitation gets, leaving no account and no session. A returning person is signed in.
- **The trip.** The card posts to `/shell/auth/sign-in/github` with the link's header
  (`bb-setup` or `bb-invitation`), from the public address only. Better Auth makes the trip's
  state: a random name, sent to GitHub and back, and a row in `platform.sqlite` (ten minutes)
  holding the code verifier and what the platform added to it, the setup token's or the
  invitation's hash (`addOAuthServerContext` in `src/auth.ts`), with a signed cookie naming it
  in the browser. GitHub's return, `GET /shell/auth/callback/github`, must bring the name and
  the cookie; the row is spent then. A return nobody started, one from another browser, or one
  used twice ends on the shell with "This sign-in with GitHub was not started here, or was
  already used. Start again." No token is in any address, and the browser cannot change what
  the state holds.
- **Who a person is** is their GitHub user id. An account is never joined to a GitHub account
  because the emails match (emails are not verified here): when GitHub's email is already an
  account's, the person is told to sign in with the password and connect GitHub in Settings.
  The email an account is made with is GitHub's primary one if verified, else another verified
  one; with none verified, no account is made (and the link is not spent), though such a GitHub
  account can be connected to an account and then signs in to it.
- **Settings** has a Sign-in section: connect GitHub (`POST /shell/auth/link/github`, the same
  trip, for the signed-in person), and disconnect it (`DELETE /shell/ways-in/github`) while a
  password is left. A GitHub account connected to one person cannot be connected to another.
- **Every return ends on the shell**: signed in, or at `/?github=<code>` (`/settings?github=` for
  a connection), whose sentence (`src/refusals.ts`) the page shows and takes out of the address.
- GitHub's tokens are kept by Better Auth, encrypted, and not used after sign-in. Removing a
  member deletes their GitHub connection with the account, so they cannot come back that way
  without a new invitation.

## Addresses

| Address                                                                 | What                                                                                            |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `/`, `/a/<app-id>/<path>`, `/setup/<token>`, `/join/<token>`            | The shell                                                                                       |
| `/apps/<app-id>/<path>`                                                 | An app's frontend files, sandboxed (page 4)                                                     |
| `/icons/<app-id>`                                                       | An app's icon, served as its files are (page 1)                                                 |
| `/shell/...`                                                            | The shell's own calls, with the session cookie, from the shell's origin only                    |
| `/shell/auth/...`                                                       | Sign-up, sign-in and sign-out (`src/http/auth.ts` lists each), GitHub's among them when set     |
| `/shell/tokens`, `/shell/tokens/<id>`                                   | A person's own tokens: list, make, end; never with a token (page 2)                             |
| `/api/w/<workspace>/<api>/<operation>`                                  | The router (page 2), with a frame token, a token that acts as a person or a backend's           |
| `/api/w/<workspace>/app.bb.box/<operation>`                             | The platform's own API, answered in process (page 2, `src/box/`)                                |
| `/api/w/<workspace>/catalog/<api>`                                      | An API's catalog, without what is private to another app                                        |
| `/api/w/<workspace>/apis`                                               | The APIs the caller may use, described, with whether it holds each item (page 2)                |
| `/api/w/<workspace>/raw/box/install`, `.../starter.tgz`, `.../guide.md` | Install a packed app, the starter, the guide (page 2, `app.bb.box`)                             |
| `/api/w/<workspace>/events`, `.../subscribe`, `.../unsubscribe`         | A frame's one event connection and its subscriptions (page 3)                                   |
| `/api/w/<workspace>/raw/<app-id>/<prefix>/...`                          | A raw route: HTTP or a WebSocket, passed through (page 3)                                       |
| `/mcp`                                                                  | The box's MCP server: three tools over every API a token that acts as a person reaches (page 2) |
| `/git/<app-id>.git/...`                                                 | An app's git repository: clone it, push to `main` to install (page 2, `src/git.ts`)             |
| `/open/<app-id>/<prefix>/...`                                           | An open route: anyone, passed to the backend with no caller, sandboxed (page 3)                 |
| `/bb/publish`                                                           | A backend publishes, on `127.0.0.1:<port>` only, with its `BB_APP_TOKEN`                        |
| `/bb/revoke`                                                            | A backend ends members' subscriptions to a key, the same way                                    |
| `/bb/members`, `/bb/members/removed`                                    | A backend lists the members, and learns of removals from a cursor, the same way (page 2)        |
| `/bb/token`, `/bb/token/revoke`                                         | A backend asks for a token that acts as a member, and ends those it gave by label, the same way |
| `/bb/git/hook`                                                          | A push's git hook hands its refs to the platform, on `127.0.0.1:<port>` only                    |
| `/.well-known/jwks.json`                                                | The public key backends verify caller tokens with                                               |

## Code

- `src/main.ts` starts it; `src/server.ts` puts the layers together; `src/lock.ts` claims the
  data directory (`platform.lock`: one platform per directory; a lock whose process is gone is
  taken over).
- `src/auth.ts` Better Auth, on a connection of its own, with GitHub when it is set;
  `src/gate.ts` who may make an account, decided inside Better Auth's user creation, for a
  password and for GitHub alike; `src/refusals.ts` the sentences a sign-up or a sign-in with
  GitHub is refused with, which the shell shows too; `src/members.ts` the workspace, members and
  invitations; `src/access.ts` the one place that ends everything a member has open.
- `src/keys.ts`, `src/jwt.ts` the signing key and tokens.
- `src/apps.ts`, `src/schema.ts` loading and checking apps (page 1); `src/backends.ts`,
  `src/supervise.ts` running backends so that none outlives the platform, even after `kill -9`
  or a closed terminal.
- `src/callers.ts` the checks of page 2 that calls, subscriptions and raw routes share;
  `src/discovery.ts` what a caller may use (`/apis`, and the catalog as a caller reads it);
  `src/tokens.ts` the tokens that act as a person a backend asks for (`agent_tokens` in
  `platform.sqlite`); `src/personal-tokens.ts` those a person makes in Settings (`bbx_...`,
  kept as a hash in `personal_tokens`);
  `src/calls.ts` an operation call's checks 3 to 7 and hop 2, the router's and the MCP server's.
- `src/mcp.ts` the MCP server's three tools, made from discovery and the catalog;
  `src/http/mcp.ts` its transport at `/mcp`.
- `src/box/` the platform's own API, `app.bb.box`: its catalog (`api.ts`), its operations, the
  install route, the starter and the guide (`box.ts`); `src/installs.ts` installing and
  removing apps; `src/builds.ts` building a version whose `app.json` has `build` (page 1,
  "Building on the box"), in its own folder, under the supervisor, in an environment made for
  it (`buildEnvironment` in `src/environment.ts`), stopped at `BB_BOX_BUILD_SECONDS` (600).
- `src/git.ts` push to publish: each app's git repository over git's smart HTTP protocol (the
  machine's own `git http-backend`, 2.11 or later; without it the door says so and nothing else
  changes), and the pre-receive hook that installs a push to `main` before it is accepted;
  `src/repos.ts` the repositories in `<data>/git`.
- `src/live/hub.ts` publish and subscribe, positions and the window of recent events;
  `src/live/front.ts` the routes that hold a connection open or pass bytes through (publish, the
  event connection, raw HTTP and WebSockets), served on Node's own events.
- `src/http/` every other route: `guard.ts` (host, plain paths, body size) runs first; the
  shell's routes carry their own origin check (`shellRoute` in `common.ts`).
- `shell/` the shell's page (React, Vite, and Astryx with its neutral theme, set up as Do Code's
  web app has it): the rail after Do Code's (`Rail.tsx`: the apps and Settings; a row at the
  foot on a phone), sign-in, the Settings page (Members, at `/settings`), an app's frame and its
  messages (`AppFrame.tsx`). `test/screenshots.ts` takes pictures of it
  (`node test/screenshots.ts`, after `pnpm build`).
- `test/` tests against the real process: sign-in and the guard, the router and backends, app
  loading, and the browser tests in Chromium, Firefox and WebKit (`browser-suite.ts`, one
  file per engine so that the three run side by side). `test/fixtures/` holds the
  fixture apps, the Python `whoami` backend among them.

## Tests

`pnpm check` in `bb-box/` builds first, then runs them. The browser test needs Playwright's
Chromium 1255 and Firefox 1572 (`playwright-core install`), and WebKit build 2311, run through
playwright-core 1.61.1. WebKit on Linux is Playwright's WebKit, not Safari. On an Ubuntu without
WebKit's libraries, `test/webkit-libs.sh` fetches them into `~/.cache/bb-box-webkit-libs`
without root.

GitHub is stood in for by a local server (`test/github.ts`: its authorize page, the code's
exchange, the user and their emails). A platform started with `github` (test/platform.ts) runs
`test/fixtures/github.ts`, a test-only entry point that sends the platform's requests to
github.com and api.github.com there; a browser test sends the browser's there with a route.
The package has no setting that moves GitHub.
