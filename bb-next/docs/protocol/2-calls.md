# Protocol 2: a call, and who is making it

Every call to an app passes through the platform. There are two hops, and each carries a token
the platform signed.

```
frontend in a frame  --(frame token)-->  platform  --(caller token)-->  the app's backend
```

## Keys

The platform signs both tokens with one Ed25519 key (JWT `alg: EdDSA`), made on first start and
kept in its data directory. The public half is served as a JWK set at
`GET /.well-known/jwks.json`. A backend verifies with that set and re-reads it when it meets a
key id it does not know.

## Hop 1: frontend to platform

```
POST /api/w/<workspace>/<api-name>/<operation>
Authorization: Bearer <frame token>
Content-Type: application/json

<the operation's input>
```

The **frame token** is a JWT the shell asks the platform for and hands to the frame (page 4). It
lives five minutes.

| Claim | Value |
|---|---|
| `iss` | The platform's address |
| `aud` | `bb-platform` |
| `sub` | The member's id |
| `app` | The id of the app whose frontend holds the token |
| `ws` | The workspace the token was made in |
| `sid` | The sign-in session it came from |
| `exp` | Five minutes from issue |

The platform does these checks in order and stops at the first that fails:

1. The token is signed by this platform, not expired, and its session and member still exist.
   Otherwise `Unauthenticated`.
2. `<workspace>` is one this server can reach for this member. In this slice that is only its
   own. Otherwise `UnknownWorkspace`.
3. An installed app serves `<api-name>` and has `<operation>`. Otherwise `UnknownOperation`.
4. The calling app (`app`) may use it: the API is in its `uses`, or it serves the API itself; and
   if the operation is `private`, the calling app is the one that serves it. Otherwise
   `Forbidden`.
5. The member has the operation's permission bundle. Otherwise `Forbidden`.
6. The body is JSON and fits the operation's `input` schema. Otherwise `InvalidInput`, with a
   message that names the first field that does not fit. The body of an operation call may be
   up to 256 KB; every other body the platform reads (the shell's routes, `subscribe`) up to
   64 KB. Larger is `InvalidInput`.
7. The backend is running. Otherwise `BackendUnavailable`.

Then it forwards (hop 2) and passes the answer back unchanged.

Every request's body must have arrived 30 seconds after its headers, or the connection is closed
with `408`. The one exception is an ndjson publish (page 3), which has an idle limit instead.
A request with `Expect: 100-continue` gets its `100 Continue` only once these checks pass.

## Answers

A query or mutation that succeeds answers `200` with the output as the JSON body.

Anything else answers with a status and this body:

```json
{ "error": { "name": "Forbidden", "message": "You need \"Change the greeting\" for this.", "from": "platform" } }
```

| Name | Status | From |
|---|---|---|
| `Unauthenticated` | 401 | platform |
| `Forbidden` | 403 | platform |
| `UnknownWorkspace`, `UnknownOperation` | 404 | platform |
| `InvalidInput` | 400 | platform |
| `BackendUnavailable` | 502 | platform |
| An error the operation declares | 422 | app |
| Anything else a backend answers | 502, as `BackendFailed` | platform |

`message` is a sentence a person can be shown.

## Hop 2: platform to backend

The platform starts each backend with this environment:

| Variable | Value |
|---|---|
| `PORT` | The port to listen on, on `127.0.0.1` |
| `BB_APP` | The app's id |
| `BB_WORKSPACE` | The workspace's id |
| `BB_PLATFORM_URL` | The platform's address, as the backend should reach it |
| `BB_JWKS_URL` | Where the platform's public keys are |
| `BB_DATA_DIR` | A directory of the app's own that survives restarts |
| `BB_APP_TOKEN` | A secret for this start of this backend. It proves which app is calling when the backend calls the platform, which in this slice is only to publish (page 3). It is in the backend's environment, so every process the backend starts sees it too. |

The backend is ready when `GET /bb/health` answers `200`. The platform restarts a backend that
exits, waiting longer after each quick failure.

A call arrives as:

```
POST /bb/op/<operation>
BB-Caller: <caller token>
Content-Type: application/json

<the input, already checked against the schema>
```

The **caller token** is a JWT that lives 60 seconds and is made for this one call.

| Claim | Value |
|---|---|
| `iss` | The platform's address |
| `aud` | The id of the app being called |
| `sub` | The member's id |
| `name`, `email` | The member's, for display |
| `role` | `owner` or `member` |
| `ws` | The workspace's id |
| `app` | The id of the app that made the call |
| `via` | `browser` in this slice. Later `agent`, `app`, `cli`. |
| `op` | `<api-name>/<operation>` |
| `jti` | Unique per call |
| `exp` | 60 seconds from issue |

**A backend must refuse a call (`401`) unless** the token verifies against the platform's keys,
is not expired, has `aud` equal to its own `BB_APP`, and has `op` equal to the operation it was
asked for. A backend listens on loopback, but that is not what protects it: another process on
the machine can reach the port, and only this check stops it.

The backend answers `200` with the output, or `422` with
`{ "error": { "name": "<a declared error>", "message": "..." } }`. A redirect is not followed
(it would carry `BB-Caller` elsewhere); it is answered as `BackendFailed`. Nor is a redirect
from `/bb/health` taken as healthy.

### What a backend is trusted with

A backend is trusted local code, like any program you run. It runs as the platform's user with
the platform's environment, so it can read the platform's signing key, its database and every
other file the platform can, and it sees every environment variable the platform has. The
caller-token check protects a backend only from processes that cannot do that; a backend that
reads the key can forge any caller token. A process a backend starts in a session of its own
(`setsid`) is not ended with it, and outlives the platform. Installing an app means trusting its
backend; only frontends are sandboxed. Separating backends (another user, or a sandbox) is later
work.

## Retries

A mutation that must land once takes a `requestId` in its input and the backend remembers it.
The platform does not retry on its own.

## The platform's own routes

Sign-in, the shell's pages, the member list and invitations are the platform's own and are not
part of this protocol in this slice. They are called only by the shell, with the session cookie,
never by a frame.
