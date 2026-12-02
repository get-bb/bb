# The platform

One Node process, written in Effect: sign-up and sign-in (Better Auth on `node:sqlite`), the one
workspace and its members, the apps (each app's backend run as a child process, its frontend
served in a sandboxed frame), the router every call passes through, and the shell page. The
contract with apps is `../docs/protocol/`.

## Start it

From `bb-next/`:

```
pnpm install
pnpm build                 # the shell, and every app's frontend and catalog
cd platform
pnpm start                 # http://127.0.0.1:4500
pnpm start --port 20950    # another port
```

On a start with no owner it prints a setup address (`/setup/<token>`): open it to make the
owner's account. After that, people join with an invitation link the owner makes.

## Settings

| Setting | How | Default |
|---|---|---|
| Data directory | `BB_NEXT_DATA` | `~/.bb-next` |
| Port | `--port <n>`, else `PORT` | `4500`, on `127.0.0.1` only |
| Public address | `BB_NEXT_URL` | `http://127.0.0.1:<port>` |
| More host names | `BB_NEXT_HOSTS`, comma-separated | none |
| Apps | `BB_NEXT_APPS`, a folder of app folders | `bb-next/apps/` |

- The public address is the `iss` of every token, and its scheme decides whether the session
  cookie is `Secure`. Backends always reach the platform at `http://127.0.0.1:<port>`.
- The platform answers only to the loopback names on its port, the public address's host and
  the names in `BB_NEXT_HOSTS` (say, a tailnet name behind `tailscale serve`). Anything else is
  refused, so a page on another name that resolves here gets nothing.
- The data directory (0700) holds `platform.sqlite` (people, sessions, invitations),
  `auth-secret`, `signing-key.json` (the Ed25519 key that signs tokens), the setup token's hash
  while there is no owner, and `apps/<app-id>/` for each backend's own data.
- Each backend gets a free port above the platform's own and the environment of page 2. Its
  output is printed with its id in front. A backend that exits is started again, waiting longer
  after each quick failure.

## Addresses

| Address | What |
|---|---|
| `/`, `/a/<app-id>/<path>`, `/setup/<token>`, `/join/<token>` | The shell |
| `/apps/<app-id>/<path>` | An app's frontend files, sandboxed (page 4) |
| `/shell/...` | The shell's own calls, with the session cookie, from the shell's origin only |
| `/api/w/<workspace>/<api>/<operation>` | The router (page 2), with a frame token |
| `/api/w/<workspace>/catalog/<api>` | An API's catalog |
| `/.well-known/jwks.json` | The public key backends verify caller tokens with |

## Code

- `src/main.ts` starts it; `src/server.ts` puts the layers together.
- `src/auth.ts` Better Auth, on a connection of its own; `src/gate.ts` who may make an account,
  decided inside Better Auth's user creation; `src/members.ts` the workspace, members and
  invitations; `src/access.ts` the one place that ends everything a member has open.
- `src/keys.ts`, `src/jwt.ts` the signing key and tokens.
- `src/apps.ts`, `src/schema.ts` loading and checking apps (page 1); `src/backends.ts`,
  `src/supervise.ts` running backends so that none outlives the platform, even after `kill -9`.
- `src/http/` every route: `guard.ts` (host, plain paths, origin, body size, caching) runs first.
- `shell/` the shell's page (React, Vite): the rail of apps, the members page, an app's frame and
  its messages.
- `test/` tests against the real process: sign-in and the guard, the router and backends, app
  loading, and the browser test in Chromium, Firefox and WebKit. `test/fixtures/` holds the
  fixture apps, the Python `whoami` backend among them.

## Tests

`pnpm check` in `bb-next/` builds first, then runs them. The browser test needs Playwright's
Chromium 1255 and Firefox 1572 (`playwright-core install`), and WebKit build 2311, run through
playwright-core 1.61.1. WebKit on Linux is Playwright's WebKit, not Safari. On an Ubuntu without
WebKit's libraries, `test/webkit-libs.sh` fetches them into `~/.cache/bb-next-webkit-libs`
without root.
