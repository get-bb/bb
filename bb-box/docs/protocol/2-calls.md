# Protocol 2: a call, and who is making it

Every call to an app passes through the platform. There are two hops, and each carries a token
the platform signed.

```
frontend in a frame  --(frame token)-->  platform  --(caller token)-->  the app's backend
another app's backend  --(its BB_APP_TOKEN)-->  platform  --(caller token)-->  the app's backend
```

A backend's call is checked as a frame's is, with the differences in "One backend calling
another" below.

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

| Claim | Value                                            |
| ----- | ------------------------------------------------ |
| `iss` | The platform's address                           |
| `aud` | `bb-platform`                                    |
| `sub` | The member's id                                  |
| `app` | The id of the app whose frontend holds the token |
| `ws`  | The workspace the token was made in              |
| `sid` | The sign-in session it came from                 |
| `exp` | Five minutes from issue                          |

The platform does these checks in order and stops at the first that fails:

1. The token is signed by this platform, not expired, and its session and member still exist.
   Otherwise `Unauthenticated`.
2. `<workspace>` is one this server can reach for this member. In this slice that is only its
   own. Otherwise `UnknownWorkspace`.
3. An installed app serves `<api-name>` and has `<operation>`. Otherwise `UnknownOperation`.
4. The calling app (`app`) may use it: the API is in its `uses`, its `uses` has `"*"` (every
   public API, page 1), or it serves the API itself; and if the operation is `private`, the
   calling app is the one that serves it. Otherwise `Forbidden`.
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
with `408`. The exceptions are an ndjson publish (page 3), which has an idle limit instead, and
an open route that takes a body larger than 1 MB (page 3, "Open routes").
A request with `Expect: 100-continue` gets its `100 Continue` only once these checks pass.

## Answers

A query or mutation that succeeds answers `200` with the output as the JSON body.

Anything else answers with a status and this body:

```json
{
  "error": {
    "name": "Forbidden",
    "message": "You need \"Change the greeting\" for this.",
    "from": "platform"
  }
}
```

| Name                                                                                                  | Status                  | From     |
| ----------------------------------------------------------------------------------------------------- | ----------------------- | -------- |
| `Unauthenticated`                                                                                     | 401                     | platform |
| `Forbidden`                                                                                           | 403                     | platform |
| `UnknownWorkspace`, `UnknownOperation`                                                                | 404                     | platform |
| `UnknownMember` (a backend's call for a member who is not here)                                       | 404                     | platform |
| `InvalidInput`                                                                                        | 400                     | platform |
| `TooManyCalls` (a backend's start with 2,000 calls in flight)                                         | 429                     | platform |
| `BackendUnavailable`                                                                                  | 502                     | platform |
| `Unavailable` ("The platform is stopping.", from the start of its stop until its backends have ended) | 503                     | platform |
| An error the operation declares                                                                       | 422                     | app      |
| Anything else a backend answers                                                                       | 502, as `BackendFailed` | platform |

`message` is a sentence a person can be shown.

## Hop 2: platform to backend

The platform starts each backend with this environment, and nothing else:

| Variable          | Value                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`            | The port to listen on, on `127.0.0.1`                                                                                                                                                     |
| `BB_APP`          | The app's id                                                                                                                                                                              |
| `BB_WORKSPACE`    | The workspace's id                                                                                                                                                                        |
| `BB_PLATFORM_URL` | The platform's address, as the backend should reach it                                                                                                                                    |
| `BB_PUBLIC_URL`   | The platform's address as people and other machines reach it (`BB_BOX_URL`), for links the backend hands out. Only the backend's open routes (page 3) are reached there without a member. |
| `BB_OPEN_URL`     | Where the backend's open routes are: `<BB_PUBLIC_URL>/open/<app-id>`                                                                                                                      |
| `BB_JWKS_URL`     | Where the platform's public keys are                                                                                                                                                      |
| `BB_DATA_DIR`     | A directory of the app's own that survives restarts                                                                                                                                       |
| `BB_APP_TOKEN`    | A secret for this start of this backend. It proves which app is calling when the backend calls the platform (below, "A backend calling the platform").                                    |
| `BB_APP_SECRET`   | The app's own secret, the same on every start (below, "An app's secret").                                                                                                                 |

and, from the platform's own environment, only these, when they are set:

- what any program needs: `PATH` (with the platform's own Node first, so `node` is the Node the
  platform runs on), `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TZ`, `LANG`, `LANGUAGE`,
  `LC_*` and `XDG_*`;
- how the machine reaches the network: `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`
  (and the same in lowercase), `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`;
- the variables named for the app: `BB_<APP>_...`, where `<APP>` is the app's id in capitals
  with `_` for `-` (`BB_NOTES_MODEL` for `notes`, `BB_AGENTS_...` for `agents`). A variable
  that also starts with a longer installed app's prefix is that app's only: `BB_NOTES_UI_THEME`
  goes to `notes-ui`, not to `notes` as well; with `notes-ui` not installed, it goes to
  `notes`. An app id whose prefix would start `BB_BOX_`
  (`box`, `box-...`) is refused when the app is loaded;
- the variables the app names in its manifest's `backend.env` (page 1): a name, or a prefix
  ending in `*` (`AGENTS_*`). It may name any variable but the platform's: another app's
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

**An app's secret.** `BB_APP_SECRET` is 32 random bytes as base64url (43 characters), for the
app to seal what it stores (a model sign-in) or to sign its own links. It is the same on every
start and another for every app: the platform makes it from a key of its own,
`app-secrets.key` in its data folder (made on first start, mode 0600), with HKDF-SHA256 and the
app's id, and keeps nothing of it in the app's folder (`BB_DATA_DIR`). So that folder alone (a
copy of it, a backup of one app) does not open what the app sealed. The platform's whole data
folder does, as it holds every app's data and the key; keeping that safe is the person's, as for
the signing key. Losing `app-secrets.key` loses every app's secret: what they sealed cannot be
opened again, and new secrets are made. A malformed key file there (not 32 bytes in base64url)
stops the platform at start, with one sentence; a well-formed file that is not the one the
platform made is not detected, and gives every app other secrets. An app derives a key for each use from it (HKDF with a
label of its own) rather than using it as it is.

**The app token must not reach what the backend starts.** A backend reads `BB_APP_TOKEN` at
start and removes it from its environment before it starts any process, so that a command it
runs (an agent's shell, say) cannot publish as the app. It does the same with `BB_APP_SECRET`.
app-kit does both as it loads, and `appToken()` and `appSecret()` give them to the backend's own
code (page 3). A backend in another language
does the same first thing (in Python, `token = os.environ.pop("BB_APP_TOKEN")`, and the secret too). Removing it
stops it being passed on; it does not hide it from a process running as the same user, which can
read the backend's starting environment (`/proc/<pid>/environ` on Linux), as it can read every
other file the platform's user can (below).

The backend is ready when `GET /bb/health` answers `200`: from then on the platform routes calls
to it (it is _routed_). What it publishes before then is held until it is (page 3). The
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

| Claim           | Value                                                                                                                                                                                                                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iss`           | The platform's address                                                                                                                                                                                                                                                                                                              |
| `aud`           | The id of the app being called                                                                                                                                                                                                                                                                                                      |
| `sub`           | The member's id; absent when a backend calls with no member                                                                                                                                                                                                                                                                         |
| `name`, `email` | The member's, for display; absent with no member                                                                                                                                                                                                                                                                                    |
| `role`          | `owner` or `member`; absent with no member                                                                                                                                                                                                                                                                                          |
| `ws`            | The workspace's id                                                                                                                                                                                                                                                                                                                  |
| `app`           | The id of the app that made the call: the frame's app, or the calling backend's                                                                                                                                                                                                                                                     |
| `via`           | `browser` for signed-in browser UI (an app frame, or Home's item query with `app: "box"`); `app` for a backend's; `agent` for one made with a backend's token that acts as a person (below), `app` then the app that asked for the token; `personal` for one made with a person's own token (below), `app` then `box`. Later `cli`. |
| `op`            | `<api-name>/<operation>`                                                                                                                                                                                                                                                                                                            |
| `jti`           | Unique per call                                                                                                                                                                                                                                                                                                                     |
| `exp`           | 60 seconds from issue                                                                                                                                                                                                                                                                                                               |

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

| Call                                                    | What                                         |
| ------------------------------------------------------- | -------------------------------------------- |
| `POST /bb/publish`                                      | Publish an event (page 3)                    |
| `POST /bb/revoke`                                       | End members' subscriptions to a key (page 3) |
| `GET /bb/members`                                       | The workspace's members now                  |
| `GET /bb/members/removed?after=<cursor>&wait=<seconds>` | The members removed since a cursor           |
| `GET /bb/members/joined?after=<cursor>&wait=<seconds>`  | The members who joined since a cursor        |
| `POST /bb/token`                                        | A token that acts as a member (below)        |
| `POST /bb/token/revoke`                                 | End the tokens this app gave with a label    |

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
until there is one or the time is up; if the platform begins to stop meanwhile, it is
`503 Unavailable` ("The platform is stopping."), as any request is once the stop has begun, and
the backend is told to stop at once. app-kit says nothing about it, nor about not reaching the
platform after that answer, until it answers again. A cursor of another database (its data was started over),
a bare number from before cursors named their database, or one past the last removal reads
from the start; anything else that is not a cursor this platform makes (`<16 hex
digits>.<number>`, whole) is `400 InvalidInput`. app-kit's `followRemovals` does all of this.

`GET /bb/members/joined` is the same for those who joined, so that a backend learns of a member
before their first call (to invite them to something by id, say): it answers
`{ "joined": [{ "id": "mem_...", "at": <ms since 1970> }], "cursor": "<opaque>" }`, read exactly
as removals are, with a cursor of its own (`<16 hex digits>.j<number>`). The two records are
apart: a removals cursor given here, or a joins cursor given to `/bb/members/removed`, is a
cursor from elsewhere and reads from the start, never as a position. The record is written by
the insert of the member's account, in the same step. From `0` it gives, in order, the members
who were here when the record began (recorded once, in the order they joined, when the
platform first opened the data folder, the owner first) and everyone who joined since,
members removed since included (their removal is in the other record). People removed before
the record began are not in it. Read `GET /bb/members` for names.
app-kit's `followJoins` follows it.

The platform does not call a backend about a removal: it ends the member's sessions, event
connections and raw connections itself (page 3, "When access is taken away"), and the backend
asks when it is ready.

## One backend calling another

A backend calls another app's operation (or one of its own) at the same address a frame does,
on the address backends are given, with its own token:

```
POST <BB_PLATFORM_URL>/api/w/<BB_WORKSPACE>/<api-name>/<operation>
Authorization: Bearer <BB_APP_TOKEN>
BB-Member: <a member's id, or no header at all>
Content-Type: application/json

<the operation's input>
```

The call is the app's, made **for the member `BB-Member` names, or for no member** when there is
no such header. To call "as the caller it serves", a backend names that caller's `sub`: a call
for a member is the same whether it comes in the minute of the person's call or an hour later
from a run or a schedule the person started. The platform checks it as it checks a frame's call
(Hop 1), with these differences:

1. **Who.** The token is the `BB_APP_TOKEN` of a backend that is running, on
   `127.0.0.1:<port>` with no `X-Forwarded-For` or `Forwarded` (`403` otherwise, as for the
   calls below). Then, if `BB-Member` is given (present, even empty): a member's id, or `400`;
   a member of this workspace by that id, not being removed; otherwise `404 UnknownMember`. A member's id is all the backend needs: it is not
   asked to show a sign-in, so a run outlives the person's 60-second caller token.
2. As for a frame.
3. As for a frame.
4. **The calling app may use it**, as for a frame: the API is in its `uses`, or it serves it; a
   `private` operation only if it serves it.
5. **The permission.** For a member: the member's, exactly as if they had called from a page
   (`owner` bundles need the owner; otherwise `Forbidden`, "Bea does not have ..."). For no
   member: only a bundle declared with `"apps": true` (page 1), which apps calling as themselves
   hold as members do; any other is `Forbidden`. So an app's API says which of its operations
   other apps may call with nobody behind them. A `private` operation is never another app's to
   call, member or not; its own backend calling it is checked as above.
6. As for a frame.
7. As for a frame. And once the body has arrived, the platform checks again that the calling
   backend's start is still running and the member is still here.

The callee gets a caller token as always (Hop 2), with `via: "app"`, `app` the calling app, and
`sub`, `name`, `email` and `role` the member's, or none of the four for no member. So a backend
tells a page's call (`via: "browser"`) from a backend's (`via: "app"`), and a call for a member
from one for nobody (no `sub`). Which members' things an app may touch for them, and what an app
as itself may touch, is the callee's to decide from these, as for any call; the platform's
check is only the one above. app-kit's `call` makes such a call, and its `serve` hands a call
with no member to a handler as an `AppCaller` (`id` undefined) only for an operation whose
permission has `"apps": true`.

**Limits.** One start of a backend may have 2,000 calls in flight at once; the next is refused
at once, `429 TooManyCalls`. That is far above anything real, and bounds a loop of calls
between backends (A calls B calls A, a bug in two apps' hooks), which would otherwise grow
until each hop's 60 seconds ran out. There is no count of hops: each call is checked on its
own. A long poll is fine: the platform waits 60 seconds for the callee's answer,
then answers `BackendUnavailable`. A call in flight when the platform begins to stop is
answered at once `503 Unavailable` ("The platform is stopping."), as any call is from then on:
app-kit's `call`, `publish`, `revoke` and `members` reject with `PlatformStopping` (a `BbError`)
on that answer. Each call's body has the same limits as a frame's (256 KB or
the operation's `maxInputBytes`, all of it within 30 seconds). One call costs what a page's call
costs: on a busy computer about 4 to 6 ms at the median, all of it the two loopback hops and the
token (the first test of `platform/test/backend-calls.test.ts` prints it).

`GET /api/w/<workspace>/catalog/<api-name>` and `GET /api/w/<workspace>/apis` (below, "What a
caller may use") take a backend's token too, with `BB-Member` or without. Following another
app's topics is page 3, "Following a topic from a backend".

## A token that acts as a person

With a token that acts as a person, whoever holds it calls as that member from anywhere: on the
platform's public address as well as on loopback. There are two kinds, taken in the same places
and checked by the same functions:

- **A backend's,** asked for by a backend for a member it serves and handed to an agent (Do
  Code, to the commands a thread runs). It reaches what the app that asked may use, and lives an
  hour.
- **A person's own,** made by a signed-in member for themselves in Settings, Tokens, for a tool
  outside the box (git on a laptop, an MCP client, a script). It reaches every public API in the
  workspace, and lives from 7 days to a year ("A person's own token", below).

### A backend's token

```
POST <BB_PLATFORM_URL>/bb/token
Authorization: Bearer <BB_APP_TOKEN>
Content-Type: application/json

{ "member": "mem_...", "label": "thread th_123" }
```

answers `200 { "token": "<a JWT>", "expiresAt": <seconds since 1970> }`. It is asked for as the
other calls of "A backend calling the platform" are (loopback only, the backend's own token:
`403`, `401` otherwise). `member` must be a member of the workspace, not being removed
(`404 UnknownMember`); `label` says what the token is for, a string of 1 to 200 characters
with no control character (`400 InvalidInput`): Agents gives the thread.

```
POST <BB_PLATFORM_URL>/bb/token/revoke
Authorization: Bearer <BB_APP_TOKEN>

{ "label": "thread th_123" }
```

ends every token this app was given with that label, answering `{ "revoked": <how many still
held> }`; what they hold open (a raw response, an event connection) closes at once.

The token is signed with the platform's key, as the others are: `iss`, `aud: "bb-platform"`,
`sub` the member, `app` the app that asked, `ws`, `via: "agent"`, `label`, `jti`, `iat`, and
`exp`, **one hour** after it was made. It ends sooner when the app revokes its label, when the
app that asked is removed (and stays ended if the app is installed again), and when its member
is removed (each use checks). The platform keeps a row for each in `platform.sqlite` until its
hour is up, so that ending one holds across a restart.

### A person's own token

Made with the shell's own routes, with the session cookie and the shell's origin only (a
request with an `Origin` that is not the shell's is `403`, reading included), never with a
token of either kind (`401`): a token cannot make a token.

| Route                             | Who                      | Answer                                                                                                                                                                |
| --------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /shell/tokens`               | every member             | `{ tokens }`, those that hold now, newest first: the owner's list has every member's, a member's only their own                                                       |
| `POST /shell/tokens {name, days}` | every member             | `{ token, id, name, member, madeAt, lastUsedAt, expiresAt }`, for the member who asks: the only answer with the token                                                 |
| `DELETE /shell/tokens/<id>`       | the owner, or its member | `{}`: it ends at once, and what it holds open closes; `404 NotFound` "There is no such token." for one that is not there for this member (another member's, or ended) |

A token in a list is `{ id, name, member: { id, name }, madeAt, lastUsedAt, expiresAt }` (times
in milliseconds since 1970; `lastUsedAt` null until it is used). `name` says what it is for: 1 to
100 characters, not blank, no control character (`400 InvalidInput`, "name must be 1 to 100
characters, with no control character: what the token is for."). `days` is 7, 30, 90 or 365, 90
when left out (`400 InvalidInput`, "days must be one of 7, 30, 90 or 365: how long the token
lasts."): every token has an end.

The token is `bbx_` and 40 letters and digits, random. The platform keeps only its SHA-256, so a
copy of `platform.sqlite` gives no token; a leaked one is found by its prefix, and its row by its
hash. It is shown once, in the answer that made it. `lastUsedAt` is written at most once an hour
for a token, never on every call.

It ends at its time, when its member or the owner ends it, and when its member is removed (at
once, as for a backend's token, closing what it holds open). An ended one is `401
Unauthenticated`, "This token has ended: it was ended in Settings, its time is up, or the person
it was for is no longer in the workspace."; a `bbx_` token the platform never made, "This is not
a token of this bb box: make one in Settings, Tokens." Ending holds across a restart. A row is
kept 30 days after its token ended, then deleted.

**What it reaches:** every public operation, topic and raw route in the workspace, as an app
with `"uses": ["*"]` reaches them (page 1), `app.bb.box` included, so that the owner's installs
and pushes; with the member's permissions, as below. The app it calls through is the platform's
own, `box`: a backend serving a call made with it gets `via: "personal"` and `app: "box"`, and
`GET .../apis` says `"caller": { "via": "personal", "app": "box", "member": ... }`. A narrower
reach chosen by the person (some APIs, read only) is the next thing it wants, and not there yet.

### Both kinds

**Where it is taken:** as `Authorization: Bearer <token>` on the API (`/api/w/<workspace>/...`:
an operation, a catalog, the APIs a caller may use, the members, the event connection and its
subscriptions) and on raw routes (`/api/w/<workspace>/raw/...`, HTTP only: a WebSocket's
`bb.token.` subprotocol takes it too), on the box's MCP server (`/mcp`, below, "Over MCP"), and
on apps' git repositories (`/git/<app id>.git`, below, "An app's git repository"). Never on the
shell's own routes, which take only the shell's cookie (so a token never makes a token), nor on the routes for backends (`/bb/...`), which take only a backend's own token
on loopback: both answer it `401`.

**What it reaches** is checked as a frame's call is (Hop 1), with the app that asked as the
calling app (for a person's own, `box` reaching every API), and these differences:

1. Check 1: the token verifies (a person's own: its hash is a row), is not past its time, has
   not ended, and its member is a member. Otherwise `401 Unauthenticated`: for a backend's,
   "This token has ended: it was revoked, its hour is up, or the app or the member it was for is
   gone."; for a person's own, the sentence above.
2. Check 4: only **public** operations, topics and raw routes, of the APIs the app that asked
   (a person's own: every API) may use (its `uses`, its own API, or every API with `"uses": ["*"]`, page 1). A private one
   is `403 Forbidden`, "... is private to <app>: a token reaches only what is public.", even the
   app's own.
3. Check 5: the member's permissions, exactly as from a page. A bundle granted to the owner,
   for a member who is not the owner: `403 Forbidden`, "Only the owner has "<title>", and <name>
   is not the owner."

**Limits** count per token, as a frame's count per sign-in: its raw connections and event
connections, and, as for a start of a backend, at most 2,000 calls in flight at once
(`429 TooManyCalls`).

The backend that serves a call made with it gets the usual caller token (Hop 2) with
`via: "agent"`, `app` the app that asked for the token (a person's own: `via: "personal"`,
`app: "box"`), and `sub`, `name`, `email` and `role` the member's: app-kit's `serve` hands it to
the handler as a `Caller` with that `via`.

## What a caller may use

```
GET /api/w/<workspace>/apis
Authorization: Bearer <a frame's token, a token that acts as a person, or BB_APP_TOKEN>
```

answers, for that caller, the APIs it may call and what is in each, with the words their
catalogs give, so that an agent (or a page, or a backend) finds what it can do without reading
every catalog. A backend's call is as itself, or for the member `BB-Member` names (above,
"One backend calling another"). Any other method is `404 UnknownOperation`.

```json
{
  "workspace": "ws_...",
  "caller": {
    "via": "agent",
    "app": "agents",
    "member": { "id": "mem_...", "name": "Bea", "role": "member" }
  },
  "apis": [
    {
      "name": "app.bb.box",
      "app": "box",
      "appName": "bb box",
      "description": "...",
      "catalog": "/api/w/ws_.../catalog/app.bb.box",
      "operations": [
        {
          "name": "apps.makeLive",
          "kind": "mutation",
          "description": "...",
          "visibility": "public",
          "permission": "install",
          "permissionTitle": "Install and remove apps",
          "holds": false,
          "refusal": "Only the owner has \"Install and remove apps\", and Bea is not the owner.",
          "path": "/api/w/ws_.../app.bb.box/apps.makeLive"
        }
      ],
      "topics": [
        {
          "name": "...",
          "description": "...",
          "visibility": "public",
          "keyed": false,
          "permission": "...",
          "permissionTitle": "...",
          "holds": true
        }
      ],
      "raw": [
        {
          "prefix": "/install",
          "description": "...",
          "visibility": "public",
          "permission": "install",
          "permissionTitle": "...",
          "holds": false,
          "refusal": "...",
          "path": "/api/w/ws_.../raw/box/install"
        }
      ]
    }
  ]
}
```

- `apis` are those the calling app may use: its `uses`, its own, or every API with `"uses": ["*"]`
  (page 1), sorted by name. For a person's own token, `caller` is `{ "via": "personal", "app":
  "box", "member": ... }` and every API is listed. `member` is `null` for a backend calling as itself.
- An operation, topic or raw route is listed when it is public, or when it is private and the
  caller is the serving app's own frame or backend. A token that acts as a person never sees a
  private one, not even its own app's (it could never call it).
- `holds` is the answer checks 4 and 5 of Hop 1 would give this caller now; when it is `false`,
  `refusal` is the sentence the call would be refused with. Check 4 of a raw route and of a
  subscription is the same (page 3).
- `description`s appear where the catalog has them (page 1). The input, output and event schemas
  are in the catalog, at `catalog`; paths are on the address the caller used.

**The catalog route gives a caller what it may use too.** `GET /api/w/<workspace>/catalog/<api>`
answers the file as written to the serving app's own frame and backend; to any other caller,
without its private operations, topics and raw routes (the rest as written: `name`,
`description`, `permissions`, `$defs`). Any caller with a token may read any API's catalog, as
before; only what it could never call is left out.

## Over MCP

```
POST /mcp
Authorization: Bearer <a token that acts as a person, or an MCP client's access token>
Content-Type: application/json
Accept: application/json, text/event-stream

<one JSON-RPC message>
```

The platform is an MCP server for the whole box (MCP's Streamable HTTP transport), made from the
catalog: an agent with a token finds and calls every public API the token reaches with three
tools, the same whatever is installed, so an app needs no tool of its own and is there as soon
as it is installed. It reaches exactly what the token reaches over HTTP, through the same
functions: what it lists is `GET /api/w/<workspace>/apis`, what it describes is the catalog route,
and a call is the router's own (checks 3 to 7, then Hop 2).

- **Stateless.** No session (no `Mcp-Session-Id`) and no stream. A request is one JSON-RPC
  message: a request is answered `200` as `application/json`; a notification, or an answer to a
  request (the server sends none), `202` with no body. `GET` and `DELETE` are
  `405 MethodNotAllowed` with `Allow: POST`; a batch, a body that is not JSON-RPC 2.0, or JSON
  that does not parse is `400` with JSON-RPC's error (`-32600`, `-32700`). A message may be up to
  2 MB and 64 KB (the largest input an operation may take, and room around it).
- **Methods:** `initialize`, `ping`, `tools/list` and `tools/call`; anything else is JSON-RPC's
  `-32601`. The versions spoken are `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`:
  `initialize` is answered with the one asked for when it is one of these, the newest otherwise;
  a later request whose `MCP-Protocol-Version` is none of these is `400`. The capabilities are
  `tools` only, with `listChanged: false` (the three tools never change). `serverInfo` is
  `{ "name": "bb-box", "title": "bb box", "version": "1" }`, and `instructions` say in a few
  sentences what the box is, how the three tools go together, and that the operation
  `app.bb.box/guide` says how to write and deploy an app.
- **Check 1, on every request:** a token that acts as a person (a backend's, or a person's own),
  or an access token an MCP client was given by signing in (below, "Signing in an MCP client"),
  and only that. No token, an ended one, a frame's token or a backend's own `BB_APP_TOKEN`: `401
  Unauthenticated` with the platform's body (a sentence that says which) and
  `WWW-Authenticate: Bearer resource_metadata="<public address>/.well-known/oauth-protected-resource/mcp"`,
  where a client finds how to sign in (RFC 9728); when a token was sent, also
  `error="invalid_token"` and the same sentence as `error_description`. The workspace, the member
  and the app whose reach it is are the token's. The guard on `Host` applies as
  everywhere; any `Origin` is taken, as on `/api` (a page on another name is refused by the
  `Host` guard, and a browser never sends the token on its own). Calls in flight count per token
  together with its HTTP calls.

| Tool             | Arguments                                                    | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_apis`      | none                                                         | `GET /apis` for the token, short: `{ workspace, caller, apis, overHttp }`, each API `{ name, app, appName, description, operations }` with `topics` and `raw` when it has any; an operation `{ name, kind, description, holds, refusal }`, a topic `{ name, description, keyed, holds, refusal }`, a raw route `{ prefix, description, holds, refusal, url }`. `overHttp` says that raw routes and topics are reached over HTTP, and where. Addresses are on the box's public address (`BB_BOX_URL`), as the guide gives them |
| `describe_api`   | `{ "api", "operation"? }`                                    | Without `operation`: the catalog as the catalog route gives it to this token, with `app` and `appName`, each operation, topic and raw route with `holds` (and `refusal`), each operation with `refusals`, each raw route with its `url`. With it: `{ api, app, appName, operation, kind, description, visibility, input, output, errors, maxInputBytes, holds, refusal, permission: { name, title, description, grantedTo, holds, refusal }, refusals, $defs }`                                                               |
| `call_operation` | `{ "api", "operation", "input"? }`, `input` `{}` if left out | The operation's answer, as a call over HTTP gives it                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

`refusals` lists what a call of that operation can answer besides its answer: the platform's
(`Unauthenticated`, `Forbidden`, `UnknownOperation`, `InvalidInput`, `TooManyCalls`,
`BackendUnavailable`, `BackendFailed`, `Unavailable`, and `app.bb.box`'s own), then the errors the
operation declares, each `{ name, status, from, when }`. An API the token's app does not use is
described too (any caller may read any catalog), with `holds: false` and the refusal.

**What a tool answers.** An answer is the tool result's `structuredContent` (an answer that is not
an object is `{ "result": <the answer> }`) and the same as JSON in one text item. **A refusal is a
tool result, never a protocol error**, so the model reads why: `isError: true`, `structuredContent`
the body HTTP would answer, and the text the refusal's name and its sentence:

```json
{
  "content": [
    {
      "type": "text",
      "text": "Forbidden: Only the owner has \"Run it\", and Bea is not the owner."
    }
  ],
  "structuredContent": {
    "error": {
      "name": "Forbidden",
      "message": "Only the owner has \"Run it\", and Bea is not the owner.",
      "from": "platform"
    }
  },
  "isError": true
}
```

An error the operation declares is the same with `"from": "app"`, its text
`<name> (from the app): <message>`; a refusal with more (`Conflict`'s `removes`) has it in
`structuredContent` and as JSON on a second line of the text. Arguments of a tool that are not
right (no `api`, say) are an `InvalidInput` tool result. Only a tool that is not one of the three,
or arguments that are not an object, are a JSON-RPC error (`-32602`).

`call_operation` checks and sends the input as JSON written out again: the bytes the backend gets
are those that were checked, and an input larger than the operation allows is `InvalidInput`,
"The input is larger than 256 KB." Its `input` is said to be an object, and a model sometimes
writes the JSON out as a string all the same (`"{\"text\": \"hi\"}"`): when the operation does
not take that string as it is, and it is JSON of an object or a list, the value inside is the
input. Describing a private operation answers the refusal a call
would; an API no app serves, "No app here serves <api>.", as the catalog route does.

### Signing in an MCP client

An MCP client outside the box (Claude, Claude Code, Cursor, ChatGPT, VS Code) is given only
`<public address>/mcp`. The box is its own authorization server, for its own MCP server and
nothing else, as the MCP authorization specification says (revision 2025-11-25, which the
clients implement; 2026-07-28 keeps it and deprecates registration in favour of documents): OAuth
2.1's authorization code with PKCE, and refresh tokens. Every address below is on the public
address (`BB_BOX_URL`), never the request's `Host`, and works only there.

| Route                                           | Answer                                                                                                                                                                                                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /.well-known/oauth-protected-resource/mcp` | `{ resource: "<public>/mcp", authorization_servers: ["<public>"], bearer_methods_supported: ["header"], resource_name: "bb box" }` (RFC 9728); the same at `/.well-known/oauth-protected-resource`                                                       |
| `GET /.well-known/oauth-authorization-server`   | RFC 8414: `issuer` the public address; the four endpoints below; `code` only; `authorization_code` and `refresh_token`; PKCE `S256` only; `none` only; `client_id_metadata_document_supported` and `authorization_response_iss_parameter_supported` true |
| `POST /oauth/register` (JSON)                   | RFC 7591: `201 { client_id: "oc_...", client_id_issued_at, client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method: "none" }`: a public client, no secret                                                                    |
| `GET /oauth/authorize`                          | `302` to the shell's page that asks the person, `/approve/<id>`; or back to the client with an error                                                                                                                                                     |
| `POST /oauth/token` (form)                      | `{ access_token: "bbma_...", token_type: "Bearer", expires_in: 3600, refresh_token: "bbmr_..." }`, `Cache-Control: no-store`                                                                                                                             |
| `POST /oauth/revoke` (form: `token`)            | `200`: the token's grant has ended, if it was one (RFC 7009)                                                                                                                                                                                             |

Any other `/.well-known/` address is `404` (OpenID Connect's included: none is offered). These
take any `Origin` and no cookie: nothing here acts as the person whose browser it is.

**How a client becomes known.** By a document at an https address that is its id (OAuth Client
ID Metadata Documents, which Claude, Claude Code, ChatGPT and VS Code use when offered): the box
fetches it when the client asks, https on the default port, only from public addresses (the
connection's own lookup drops loopback, private, link-local, shared and reserved ones), no
redirect followed, 5 seconds and 5 KB at most, kept as its `Cache-Control` says (an hour at
most). It must name itself as its `client_id`, list `redirect_uris`, have no secret, and let the
client authenticate with nothing (`token_endpoint_auth_method` `none`, or `none` among
`token_endpoint_auth_methods_supported`). Or by registering (RFC 7591, which Cursor uses): up to
10 `redirect_uris`, `client_name` up to 100 characters (control characters and those that turn
text around are taken out). A registered client nobody approved is forgotten after a day; one
approved, 30 days after its last grant is gone; at most 1000 are kept, the oldest nobody approved
making room for a new one. A redirect address is https, `http` on `127.0.0.1`, `[::1]` or
`localhost` (a program on the person's computer, any port: RFC 8252), or an app's own scheme
(`cursor://`), never `javascript:`, `data:` and the like, and with no fragment.

**The authorization request** takes `response_type=code`, `client_id`, `redirect_uri` (matched
exactly to one the client has, but for the port of a loopback address), `code_challenge` with
`code_challenge_method=S256`, `state`, and `resource`: the MCP server's address, or the box's (it
serves one MCP server); left out, the same. A client the box does not know, a missing
`redirect_uri` or one that does not match, or a parameter sent twice, is said on the shell's page
(`/approve/<id>` shows the sentence to anyone) and the browser is not sent to the client. Anything
else wrong goes back to the client as RFC 6749 says, with `error`, `error_description`, `state`
and `iss`: `unsupported_response_type`, `invalid_request` (no PKCE, a method other than `S256`),
`invalid_target` (another resource).

**The person's answer.** The page shows the name the client gave, said to be its own word; where
it is described, for a client known by its document; where it sends the person back to (a site's
host; a program on this computer, with a warning that any program there can listen; an app's
scheme, with the same warning); and what approving gives: what the person can do here, through
the box's APIs, until they end it. A person who is not signed in signs in first (with a password,
or through GitHub, which comes back to the page) and is asked the same question. It is asked
every time a client asks: an earlier approval of the same client is never taken as this one. The
page answers with the shell's routes, the cookie and the shell's origin only (another origin,
`null` included, is `403`), and cannot be framed:

| Route                                  | Answer                                                                                                                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /shell/approvals/<id>`            | `{ client: { name?, documentHost? }, redirect: { uri, kind, host }, expiresAt }`; `400 InvalidInput` with the sentence for a request refused on the page; `404` once answered or after ten minutes |
| `POST /shell/approvals/<id> {approve}` | `{ url }`: where the page sends the browser, the client's address with `code`, `state` and `iss`, or `error=access_denied`. Once                                                                   |
| `GET /shell/clients`                   | `{ clients, mcp }`: the grants that hold, newest first, the owner's list every member's; `mcp` the address to give a client                                                                        |
| `DELETE /shell/clients/<id>`           | `{}`: it ends at once; `404` for one that is not there for this member                                                                                                                             |

A client in the list is `{ id: "og_...", client, redirect, member: { id, name }, approvedAt,
lastUsedAt }`.

**The token endpoint.** A form (`application/x-www-form-urlencoded`), with `client_id` and no
secret (a `client_secret`, or `Authorization: Basic`, is `401 invalid_client`: the box gives
none). `grant_type=authorization_code` takes `code`, `code_verifier` and, if sent,
`redirect_uri` and `resource`: a code works once, for a minute, for the client and the way back
it was given for, with the verifier of its challenge; turned in a second time, the grant it gave
ends. `grant_type=refresh_token` takes `refresh_token`: a new access token and a new refresh
token, the one turned in spent. A spent one turned in again within half a minute is given a
pair again (a client whose answer was lost, or two of its processes asking at once;
`BB_BOX_MCP_REFRESH_GRACE_SECONDS`, 0 for never); later than that it ends the grant, whoever
holds the other copy. Refusals are RFC 6749's, `400` with `{ error, error_description }`: `invalid_grant`
(a code or refresh token that is unknown, spent, past its time, another client's, of a grant that
ended, or whose person is gone; a verifier that does not match), `invalid_request`,
`invalid_client` (`401`), `invalid_target`, `unsupported_grant_type`.

**A grant** acts as the person who approved it, with their reach, as a person's own token does:
every public API through the platform's own app (`box`, `via: "personal"` to a backend), on
`/mcp` only. Its tokens on the API, raw routes, git or the shell are `401 Unauthenticated`, "This
token was given to an MCP client, and is taken on /mcp only: for anything else, make a token in
Settings, Tokens." Its access token lives an hour; its refresh token 90 days, and each refresh
gives another 90. It ends when its person or the owner ends it in Settings, when the client
revokes it, after 90 days without a refresh, and when its member is removed (at once: each use
checks). An access token of a grant that ended is `401` "This client's approval has ended: it was
ended in Settings or by the client, it went unused for 90 days, or the person who approved it is
no longer in the workspace. Connect the client again." Only the tokens' SHA-256 are kept, so a
copy of `platform.sqlite` gives none; they are never written to the log. What it holds open is
tracked as a token's, under `token:<grant id>`.

**Limits per address** (as every limit counts it: behind a proxy with `BB_BOX_TRUST_PROXY`, the
caller's): 20 registrations an hour; 60 requests a minute to the token and revocation endpoints
together; 60 authorization requests a minute (each may fetch a document). Over the limit: `429`
with `temporarily_unavailable` and `Retry-After`.

## Retries

A mutation that must land once takes a `requestId` in its input and the backend remembers it.
The platform does not retry on its own.

## The platform's own API: `app.bb.box`

The platform serves one API itself, in its own process, under the app id `box` (which no app
may take, page 1): installing apps (docs/installing-apps.md). It is in the catalog like any
app's (`GET /api/w/<workspace>/catalog/app.bb.box`, every item described), an app lists it in
`uses` to call it, and a call to it is checked by the same steps as any (Hop 1, and "One backend
calling another"); only, where a call would go to a backend (step 7 and Hop 2), the platform
answers it. A refusal there is the platform's (`from: "platform"`), with the statuses of the
installer: `InvalidInput` 400, `Forbidden` 403, `NotFound` 404, `TimedOut` 408, `Conflict` 409
(with `removes`, the list a removal must name), `NotLive` 422 (with what the backend printed),
`BuildFailed` 422 (a build, page 1's `build`, that failed, ran out of time or was stopped: the
sentence, then the last 40 lines it printed after "It printed:"), `Unavailable` 503 (the platform
is stopping).

| Permission | Who                   | What it covers                                                                |
| ---------- | --------------------- | ----------------------------------------------------------------------------- |
| `read`     | every member          | `apps.list`, `guide`, the raw routes `/starter.tgz` and `/guide.md`           |
| `install`  | the workspace's owner | `apps.makeLive`, `apps.remove`, `apps.installAgain`, the raw route `/install` |

| Operation           | Input                               | Answer                                                                                                                                   |
| ------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `apps.list`         | `{}`                                | `{ apps }`: each app's id, name, live version (null once removed), versions newest first, `dependents`, `comesWithBbBox`, `usesEveryApi` |
| `apps.makeLive`     | `{ "app": "notes", "version": 1 }`  | `{ app, version, message }`                                                                                                              |
| `apps.remove`       | `{ "app": "notes", "with": [ids] }` | `{ app, version: null, removed, message }`; `with` must be exactly its dependents                                                        |
| `apps.installAgain` | `{ "app": "agents" }`               | `{ app, version, message }`: the version that came with bb box, live again; or the tip of `main` of its repository, built anew           |
| `guide`             | `{}`                                | `{ guide }`: the guide to writing an app, in Markdown, with this box's address and workspace                                             |

Its raw routes, at `/api/w/<workspace>/raw/box/<prefix>`:

- `POST /install` with an app's folder packed as a `.tgz` as the body: installed as a new
  version (built first, if its `app.json` has `build`) and made live, answered `{ app, version,
  message }` once it is live, which a build can make minutes. The body is read as it arrives,
  straight into the unpacking, with **no limit of size**; the only deadline is that something of
  it arrives every 30 seconds (`408 TimedOut`, "Nothing more of the archive arrived for 30
  seconds. Nothing was installed.", and nothing of it is kept).
- `GET /starter.tgz`: the starter (`application/gzip`), what an app is begun from.
- `GET /guide.md`: the guide (`text/markdown`), as the operation `guide` gives it.
- `/git`: each app's git repository (below), the same door as `<box>/git/`.

## An app's git repository

Every app may have a git repository on the box, served with git's smart HTTP protocol (the
machine's own `git http-backend`, run by the platform for each request):

```
<box>/git/<app id>.git                                  for git clone, git fetch and git push
<box>/api/w/<workspace>/raw/box/git/<app id>.git        the same, as app.bb.box's raw route /git
```

Only `info/refs` (with `service` `git-upload-pack` or `git-receive-pack`), `git-upload-pack` and
`git-receive-pack` under that address are served. Bodies are streamed both ways with no limit
of size; a request's body is cut off only when nothing of it arrives for 30 seconds.

**Who may.** A token that acts as a person (above), as `Authorization: Bearer <token>` (`git -c
http.extraHeader="Authorization: Bearer <token>"`), or as the password of HTTP basic
authentication with any user name. It is checked as a call to `app.bb.box`'s raw route `/git`
is, with the same functions: the token's app must reach `app.bb.box` (a person's own always
does), and the member must hold `install`. Only the owner pushes and clones. Never a cookie or a frame's token. Refusals are
plain text, one sentence, which git prints as `remote:` lines:

| Status | When                                                                                                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401`  | No token, or one that has ended (with `WWW-Authenticate: Basic realm="bb box"`, so that git asks)                                                                                 |
| `403`  | A frame's token; a member who is not the owner (`Only the owner has "Install and remove apps", ...`)                                                                              |
| `404`  | Not one of the three addresses above; a name that is not an app id; a clone of an app with no repository ("Jot has no repository here: it was uploaded or came with bb box, ...") |
| `503`  | The machine has no git 2.11 or later with `git http-backend`; nothing else of the platform changes                                                                                |

**What a push does.** The repository is `<data>/git/<id>.git`, bare, made by the first push to
an id an app may have (not `box`). A push that moves `main` is installed before it is accepted:
the pushed commit's files (`git archive`, read from where git keeps a push's objects until it
is accepted) go to the installer exactly as an upload of the same files would, as the pusher,
one change at a time, and the push is accepted only if that version went live. What the
platform says comes back in the push's output, on `remote:` lines:

- `Jot version 2 is live.`: accepted; `main` is the commit. The version's `source` is `git`, its
  `commit` the commit's hash. With the same files as the live version: `Jot version 1 is
  already live with these files.`, accepted, and nothing else changes.
- Any refusal of an install, the same sentence (`NotLive`'s with what the backend printed after
  "It printed:", `BuildFailed`'s with the end of what the build printed): the push is rejected
  and `main` does not move. Also refused: `app.json`'s `id` that is not the repository's name
  (both are named), a backend whose `package.json` names `dependencies` with no `node_modules`
  and no `build`, deleting `main`, and a push whose `main` moved since the pusher fetched (`main
  moved since you fetched it: ...`).
- A version that is built (page 1, `build`) says so first (`Building Jot version 3.`), then each
  command (`$ npm ci`) and every line it prints, as it prints it, then `Jot version 3 is built.`,
  before the sentence above. While a build prints nothing, git sends a keepalive every 5 seconds
  (`receive.keepAlive`), so that a proxy in front does not take the push for dead. A pusher who
  goes away (Ctrl-C, a dropped connection) calls the build off: it is stopped with every process
  it started, and the version is recorded refused.
- Other branches and tags are kept, and nothing is installed from them: `Only main is installed:
  try, v2 are kept, and nothing is installed from them.` A forced push to `main` is a push like
  another.

Two pushes to one repository take their turn: the second's hook waits until the first has
ended. Making another version live does not move `main`. Removing an app keeps its repository,
and a later push installs it again; deleting a removed app's data deletes its repository too.
A clone gives back `main` and every branch and tag pushed.

For it, `apps.list` gives each version its `source` (`bb-box`, `upload` or `git`) and a pushed
one's `commit`, and each app `repository` (whether it has one with a `main`); and
`apps.installAgain`, for an app with no version that came with bb box, installs the tip of its
repository's `main` as a push of it would. The raw route `/git` takes `install`.

## The platform's own routes

Sign-in, the shell's pages, the member list and invitations are the platform's own and are not
part of this protocol in this slice. They are called only by the shell, with the session cookie,
never by a frame.
