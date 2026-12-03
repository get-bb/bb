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
6. The body is JSON in UTF-8, without a byte order mark, and fits the operation's `input`
   schema (the backend is sent the very bytes that were checked). Otherwise
   `InvalidInput`, with a message that names the first field that does not fit. The body of an operation call may be
   up to 256 KB, or up to the operation's own `maxInputBytes` (page 1, at most 2 MB); every
   other body the platform reads (the shell's routes, `subscribe`) up to 64 KB. Larger is
   `InvalidInput`, naming the limit.
7. The backend is running. Otherwise `BackendUnavailable`.

Then it forwards (hop 2) the body's bytes as they came, the very bytes that were checked (JSON
written out again can be larger, `9e20` as 21 digits), and passes the answer back unchanged.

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

The platform starts each backend with this environment, and nothing else:

| Variable | Value |
|---|---|
| `PORT` | The port to listen on, on `127.0.0.1` |
| `BB_APP` | The app's id |
| `BB_WORKSPACE` | The workspace's id |
| `BB_PLATFORM_URL` | The platform's address, as the backend should reach it |
| `BB_PUBLIC_URL` | The platform's address as people and other machines reach it (`BB_BOX_URL`), for links the backend hands out. Only the backend's open routes (page 3) are reached there without a member. |
| `BB_OPEN_URL` | Where the backend's open routes are: `<BB_PUBLIC_URL>/open/<app-id>` |
| `BB_JWKS_URL` | Where the platform's public keys are |
| `BB_DATA_DIR` | A directory of the app's own that survives restarts |
| `BB_APP_TOKEN` | A secret for this start of this backend. It proves which app is calling when the backend calls the platform (below, "A backend calling the platform"). |

and, from the platform's own environment, only these, when they are set:

- what any program needs: `PATH` (with the platform's own Node first, so `node` is the Node the
  platform runs on), `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `LANG`, `LANGUAGE`,
  `LC_*` and `XDG_*`;
- how the machine reaches the network: `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`
  (and the same in lowercase), `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`;
- the variables named for the app: `BB_<APP>_...`, where `<APP>` is the app's id in capitals
  with `_` for `-` (`BB_NOTES_MODEL` for `notes`, `BB_DO_CODE_...` for `do-code`). A variable
  that also starts with a longer installed app's prefix is that app's only: `BB_NOTES_UI_THEME`
  goes to `notes-ui`, not to `notes` as well; with `notes-ui` not installed, it goes to
  `notes`. An app id whose prefix would start `BB_BOX_`
  (`box`, `box-...`) is refused when the app is loaded;
- the variables the app names in its manifest's `backend.env` (page 1): a name, or a prefix
  ending in `*` (`DOCODE_*`). It may name any variable but the platform's: another app's
  included (backends are trusted code; this keeps accidents out, not a backend that wants
  more).

Never the platform's own settings, `BB_BOX_...`: a manifest that names one, or a prefix that
could match one (`BB_B*`, `BB_*`), is refused when the app is loaded, and none is given
whatever the manifest says.

That is how a person's settings reach an app on purpose (a model key, say): set it where the
platform starts, and the app that is meant to have it gets it.

Nothing else of the platform's environment reaches a backend: not the platform's own settings,
not a variable the person happened to have set for something else. A variable the manifest names
that the platform also sets is refused when the app is loaded.

**The app token must not reach what the backend starts.** A backend reads `BB_APP_TOKEN` at
start and removes it from its environment before it starts any process, so that a command it
runs (an agent's shell, say) cannot publish as the app. app-kit does this as it loads, and
`appToken()` gives the token to the backend's own code (page 3). A backend in another language
does the same first thing (in Python, `token = os.environ.pop("BB_APP_TOKEN")`). Removing it
stops it being passed on; it does not hide it from a process running as the same user, which can
read the backend's starting environment (`/proc/<pid>/environ` on Linux), as it can read every
other file the platform's user can (below).

The backend is ready when `GET /bb/health` answers `200`: from then on the platform routes calls
to it (it is *routed*). What it publishes before then is held until it is (page 3). The
platform restarts a backend that exits, waiting longer after each quick failure, and tells the
frames that use it (page 3, "A backend's state").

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

A backend is trusted local code, like any program you run. It runs as the platform's user, so
it can read the platform's signing key, its database and every other file the platform can. The
caller-token check protects a backend only from processes that cannot do that; a backend that
reads the key can forge any caller token. A process a backend starts in a session of its own
(`setsid`) is not ended with it, and outlives the platform. Installing an app means trusting its
backend; only frontends are sandboxed. Separating backends (another user, or a sandbox) is later
work. What a backend runs on someone's behalf (an agent's commands) is not trusted by the
platform's rules either way: the environment above is all it can inherit, and keeping it from
the rest is the backend's to do.

## A backend calling the platform

A backend calls the platform at `BB_PLATFORM_URL` with `Authorization: Bearer <BB_APP_TOKEN>`.
These calls are answered only on that loopback address (`Host` exactly `127.0.0.1:<port>`, no
`X-Forwarded-For` or `Forwarded`: `403` otherwise), and a missing or unknown token is `401`.

| Call | What |
|---|---|
| `POST /bb/publish` | Publish an event (page 3) |
| `POST /bb/revoke` | End members' subscriptions to a key (page 3) |
| `GET /bb/members` | The workspace's members now |
| `GET /bb/members/removed?after=<cursor>&wait=<seconds>` | The members removed since a cursor |

`GET /bb/members` answers
`{ "members": [{ "id": "mem_...", "name": "Ada", "email": "ada@example.com", "role": "owner" }] }`,
in the order they joined, for names of people who are not the caller, a picker, and the like.

`GET /bb/members/removed` is how a backend learns that a member was removed, so that it can end
what was theirs (their machines, their stored credentials). It answers
`{ "removed": [{ "id": "mem_...", "at": <ms since 1970> }], "cursor": "<opaque>" }`: the
removals after `after`, oldest first, at most 100 (ask again from the cursor for more), and the
cursor to ask from next. `after` is `0` for the start, or a cursor this platform gave. A cursor
names the database it came from, so one from another (a data folder started again) reads this
one from the start rather than skipping. The record of a removal is written by the deletion of
the member itself, in the same step: there is no removal without its record, and a removal
made twice at once is recorded once. Each removal reaches a backend at least once: a backend
that fails to deal with a batch asks again from the same cursor and gets it again, with any
removals after it. The platform keeps every removal, so a removal made while
the backend was not running (or not asking) is answered the next time it asks from the cursor
it kept; a backend keeps the cursor with what it has done about the removals, and asks again
from it when it starts. With `wait` (up to 25 seconds) and no removal yet, the answer waits
until there is one or the time is up. A cursor of another database (its data was started over),
a bare number from before cursors named their database, or one past the last removal reads
from the start; anything else that is not a cursor this platform makes (`<16 hex
digits>.<number>`, whole) is `400 InvalidInput`. app-kit's `followRemovals` does all of this.

The platform does not call a backend about a removal: it ends the member's sessions, event
connections and raw connections itself (page 3, "When access is taken away"), and the backend
asks when it is ready.

## Retries

A mutation that must land once takes a `requestId` in its input and the backend remembers it.
The platform does not retry on its own.

## The platform's own routes

Sign-in, the shell's pages, the member list and invitations are the platform's own and are not
part of this protocol in this slice. They are called only by the shell, with the session cookie,
never by a frame.
