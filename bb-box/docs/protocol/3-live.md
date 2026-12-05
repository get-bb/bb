# Protocol 3: events and raw routes

There are two ways for something to stay live, and an app can use either or both.

- **Events.** The platform runs publish and subscribe. A backend publishes an event with one
  request; the platform delivers it to everyone subscribed who may see it. No app writes its own
  fan-out, reconnection or cleanup.
- **Raw routes.** The platform checks the caller and passes the bytes through, for an app that
  has a live protocol of its own.
- **Open routes.** The same, for callers that are not a member (a computer's daemon, a picture
  in an `<img>`, the return from another site's sign-in): the platform checks nobody, and
  bounds what passes instead.

## Topics

An API declares its topics in its catalog (page 1). A topic has a name, a permission bundle, a
visibility like an operation's, and the shape of its events. A topic may take a **key**, so that
one declaration covers many channels: the topic `thread` with the key `th_123`.

A topic's address is `<api-name>/<topic>` or `<api-name>/<topic>/<key>`. A key is 1 to 200
letters, digits and `._~-`.

## Publishing (backend to platform)

```
POST <BB_PLATFORM_URL>/bb/publish
Authorization: Bearer <BB_APP_TOKEN>
Content-Type: application/json

{ "topic": "thread", "key": "th_123", "event": { "type": "message", "id": "m_9", "text": "hi" } }
```

- `BB_APP_TOKEN` is a secret the platform gives a backend in its environment at start, new on
  every start, which the backend takes out of its environment at once (page 2). It says which
  app is publishing; an app can publish only to topics of the API it serves.
- `/bb/publish` is answered only on the address backends are given: the request's `Host` must be
  exactly `127.0.0.1:<port>` and carry no `X-Forwarded-For` or `Forwarded` (`403` otherwise).
  That keeps out a proxy that says it is one, not one that dials the loopback address, rewrites
  `Host` and adds nothing: **a proxy in front of the platform must not forward `/bb/` from
  outside.** (The app token is still needed either way.) A missing or unknown token is `401`; a
  topic that is not a string is `InvalidInput`; a topic the app's API does not declare is
  `UnknownOperation`; a malformed item, one that is not UTF-8, a key where none is taken (or
  none where one is), or an item over 64 KB (in bytes, as sent) is `InvalidInput`.
- The answer is `200` with `{ "position": "<string>" }`.
- **A publish waits until the backend is routed.** A backend may publish as soon as it starts:
  what it publishes before the platform routes calls to it (before its first `200` from
  `GET /bb/health`, page 2) is held, and published, and answered, once it is. So a frame told
  by an event to read is never told before it can. What one start publishes meanwhile is held
  in one queue, in the order each item arrived, across all its requests, and is bounded: at
  most 1,000 events and 4 MB held, and 100 requests waiting. Past either, the item or request
  is refused at once with `502 BackendUnavailable`, in words; what was held before it stays. A
  bad item in a held request refuses it at once, as on a routed start, and the items before it
  stay held. If that start of the backend ends before it is routed, what it held is dropped and
  every request waiting is answered `502 BackendUnavailable` (the backend is gone; a new start
  has a new token). It waits for nothing else: a routed backend's publish goes out at once.
- The body may instead be several such objects, one per line, with
  `Content-Type: application/x-ndjson`, kept open for as long as the backend likes. That is how a
  reply is published as it is written, without one request per piece. Each line is published as
  soon as it has arrived. When the body ends the answer is `200` with the last position and a
  `count`; a bad line ends the request with its error, and nothing after it is published (the
  rest of the body is read and dropped for five seconds, so the error arrives whole). A blank
  line publishes nothing and keeps the request open: with no whole line for 30 seconds (bytes
  of a line that has not ended do not count) the request ends with `408 TimedOut`. There is no
  limit on how long it stays open otherwise. A publish refused before its body is read (not a
  `POST`, not on the loopback address, not a backend's token) is answered the same way: the
  rest of the body is read and dropped for five seconds, then the connection is closed.
- An event is a JSON object with a `type`. The platform does not check it against the topic's
  declared shape.

## Subscribing (frontend to platform)

A frame opens **one** connection for all of its subscriptions. Browsers allow only about six
connections to one host, and the shell and every frame share this host, so one stream per
subscription would run out.

```
POST /api/w/<workspace>/events
Authorization: Bearer <frame token>
```

The request has no body (one is `InvalidInput`). One sign-in may hold at most 20 event
connections open at once (one per frame is the rule; the rest is room for several tabs); the
next is refused with `429 TooManyConnections`.

The answer is `200`, `Content-Type: text/event-stream`, and its first event names the connection:

```
data: {"type":"open","connection":"c_7f3a"}
```

The frame then adds and removes subscriptions with ordinary calls:

```
POST /api/w/<workspace>/subscribe
{ "connection": "c_7f3a", "topic": "app.bb.agents/thread/th_123", "from": "<position, optional>" }

POST /api/w/<workspace>/unsubscribe
{ "connection": "c_7f3a", "topic": "app.bb.agents/thread/th_123" }
```

`subscribe` is checked like an operation (page 2, checks 1 to 5, with the topic's visibility and
permission in place of the operation's) and answers `200` with `{ "position": "<latest>" }`, or an
error. Beside page 2's errors it can answer:

| Name                   | Status | When                                                                                   |
| ---------------------- | ------ | -------------------------------------------------------------------------------------- |
| `UnknownConnection`    | 404    | No such connection, or one opened by another member, sign-in or app                    |
| `PositionGone`         | 410    | `from` is no longer kept, or its replay is too big (below)                             |
| `Forbidden`            | 403    | Beside page 2's reasons: a key the member may not have ("Who may subscribe")           |
| `TooManySubscriptions` | 400    | The connection already holds 100 subscriptions, counting those still being asked about |
| `Unsubscribed`         | 409    | The frame unsubscribed while the backend was being asked ("Who may subscribe")         |
| `Unauthenticated`      | 401    | Beside page 2's reasons: the sign-in ended while the backend was being asked           |

Events then arrive on the connection:

```
data: {"topic":"app.bb.agents/thread/th_123","position":"e3:42","event":{"type":"message","id":"m_9","text":"hi"}}

: ping
```

- A line starting with `:` is a comment, and a reader skips it. `: ping` is a keep-alive, sent
  every 10 seconds. A bare `:` follows each burst of events once nothing more has been written
  for 10 milliseconds, and again at 100 and at 500: some readers (Playwright's WebKit) hand the
  page nothing of a read until another read brings more bytes, so without it the last event of
  a burst would wait for the next keep-alive. It must arrive in a read of its own, after the
  event, to do that; a reader slow to read takes the first `:` with the event, and a later one
  pushes both through.
- A connection whose unsent events pass 512 KB (a reader that does not keep up) is closed, with
  no `closed` event: the frame opens a new one and subscribes again from the last position it
  saw. The platform never holds more than that for one connection.
- A frontend reads the connection with `fetch` and a body reader, not `EventSource`, because it
  is a `POST` with a bearer token.
- When the platform stops, every connection simply ends, with no `closed` event: `closed` means
  access was taken away, and a stop is not that. A frame opens a new connection after a second,
  then waits 2 seconds, then 3 after each attempt that fails, and tries at once when a call of
  its own reaches the platform meanwhile, for as long as it has a subscription. Once an attempt
  could not reach the platform, its positions may be gone (a restart), so it subscribes afresh
  and reads again (below); otherwise it subscribes again from its last positions. It stops only
  when the shell says the person is signed out. app-kit does all of this.

## A backend's state

A frame is told on its event connection where each backend it may call stands (one that
serves an API its app uses, every one with `"uses": ["*"]`, or its own):

```
data: {"type":"backend","api":"app.bb.agents","state":"running","start":"3f9a2c1e.4"}
data: {"type":"backend","api":"app.bb.agents","state":"stopped"}
```

- Right after `open`, one for each such backend, then one each time it changes. `running` is
  sent when the platform routes calls to it; `stopped` when it exits after that (until it is
  routed again its calls are refused `502 BackendUnavailable`). Nothing is sent as the platform
  itself stops: the connection ends.
- `start` names that start of the backend: a new one each time it is routed again, and after
  the platform restarts. A frame that sees a new `start` after one it knew knows the backend
  started again, and what it had not published yet is lost: it reads again what it shows from
  that API. app-kit does this (`onGone` for each subscription to that API's topics) and tells
  the app (`onBackend`, in app-kit's README).
- A backend that is running but does not answer (busy, or stuck) is still `running`: this is the
  platform's word on its process, not on how well it serves.

## Following a topic from a backend

A backend follows another app's topic (or one of its own) as a frame does, as itself, with no
member, on the address backends are given and with its `BB_APP_TOKEN` in place of a frame
token (page 2, "One backend calling another", for where it may call from):

```
POST <BB_PLATFORM_URL>/api/w/<BB_WORKSPACE>/events          the connection, as above
POST <BB_PLATFORM_URL>/api/w/<BB_WORKSPACE>/subscribe       { "connection", "topic", "from"? }
POST <BB_PLATFORM_URL>/api/w/<BB_WORKSPACE>/unsubscribe     { "connection", "topic" }
```

- It is checked as a frame's `subscribe` is, with the topic's permission held only if its
  bundle has `"apps": true` (page 1), and never a `private` topic of another app. With
  `BB-Member` it is refused (`400 InvalidInput`): a backend follows as itself.
- **Keys.** `any`: any key. `own`: refused, as there is no member. `ask`: the serving backend is
  asked as for a frame, with a caller token that has no `sub`, `via: "app"` and `app` the
  follower, so it can say yes to that app only (Machines' `jobs/<app>.<scope>`).
- The connection is that start of the backend's: only it can subscribe on it, and it ends when
  that start does. A start may hold 20 at once, each with up to 100 subscriptions. Removals do
  not touch it (there is no member); `revoke` with no member ends its subscription to that key
  as it ends everyone's.
- It is told each backend's state as a frame is ("A backend's state"): those of the APIs its app
  uses, and its own. A new `start` of the backend it follows means what that backend had not
  published yet is lost: it reads again. Its positions are not lost: the platform holds the
  events, not the backend, so a position from before the backend started again is still good,
  and a subscription from it is replayed what it missed, once (the rule for `PositionGone`,
  below, is the same). When the platform itself starts again, the follower's connection ends;
  it opens a new one, which finds its positions gone, and reads again.
- app-kit's `follow` and `onBackend` (for a backend) do all of this on one connection, as the
  frame's `subscribe` does: `onGone` is the moment to read again.

## Positions, and missing nothing

- Every event on a topic address has a **position**: an opaque string, in order, that belongs to
  that address. (Today it is `<an id>:<a count>`, the id new each time the platform starts to
  hold the address and never used twice; nothing may rely on that.)
- The platform keeps the recent events of each address in memory: the last 1,000, the last
  4 MB, or the last five minutes, whichever is least. Once a minute it drops what is older and
  forgets an address with no events left and no subscriber.
- `subscribe` with `from` replays every kept event after that position. **The rule for
  `PositionGone`:** `from` is accepted only if it is a position of this address since the
  platform last started to hold it, and every event after it is still kept. The event at the
  position itself need not be. So a position from another address, from before a restart, from
  before the address was forgotten, or older than what is kept is `PositionGone`.
  So is a replay bigger than the connection may hold unsent (512 KB, less what is still
  unsent on it): the replay is written in one go, so it would only close the connection, and
  the frame would come back from the same position for ever. The platform answers
  `PositionGone` before writing any of it, and the frame reads again.
- **To show something that changes without a gap: subscribe first, then read.** Subscribe to the
  topic, then call the query for the current page, then apply the events that arrived, skipping
  any the page already contains (events carry the ids of what they are about). After a
  reconnect, subscribe again with the last position; on `PositionGone`, read the page again.
- The platform keeps no history beyond that. What must last lives in the app, and is read with a
  query.

## Who may subscribe

`subscribe` is checked like an operation (above). Then a keyed topic's `keys` (page 1) says which
of its keys a member may have, before anything is subscribed or replayed:

- **`any`** (or no `keys`): any key, for anyone with the topic's permission.
- **`own`**: only the member's own id (`member/mem_9` for `mem_9`). The platform checks it;
  nothing is asked. For what belongs to one member: their notices, their view of a list.
- **`ask`**: the platform asks the backend that serves the topic, on every `subscribe` (one
  after a reconnect too, and one with `from`):

  ```
  POST /bb/subscribe/<topic>
  BB-Caller: <caller token, with op "subscribe:<api-name>/<topic>">
  Content-Type: application/json

  { "key": "th_123" }
  ```

  `200` lets the member subscribe, whatever its body (which is not read); `403` refuses, as
  `Forbidden`, with the backend's `error.message` if it gave one (only the first 16 KB of a
  refusal is read, and only what has come by the 5 seconds; a refusal whose message does not
  come in time is still a refusal, with the platform's message). Anything else, a backend that
  is not running, or no answer within 5 seconds, is `BackendFailed` or `BackendUnavailable`
  (`502`): refused for now, not for good. When that happens to a subscription app-kit is making
  again after a reconnect, it tries that subscription again by itself, waiting longer each time
  (1 second, then 2, then 3 each time), while the connection and the others carry on; a first subscribe
  that is refused rejects to its caller, as any refusal does. An answer that comes for a
  connection that has since ended changes nothing: the next connection makes the subscription
  again. Every subscribe waits on this answer, so a backend
  answers from what it holds. The caller token's `app` is the frame's app, which need not be
  the one serving the topic.

  While it waits, the subscribe holds a place on its connection as a subscription does (the
  100 count both). The backend's yes is acted on in one step with the checks that can have
  changed meanwhile, and the subscribe is refused if any did: an end from the backend
  (`Forbidden`, "Your access to this has ended."), the frame unsubscribing
  (`409 Unsubscribed`), the connection closing (`UnknownConnection`), or the sign-in ending, as
  a removal or an expiry does (`Unauthenticated`). After an end, an unsubscribe or a close the
  backend's answer is no longer waited for, and does not count whatever it is.

A subscribe that is refused gets nothing: no position, and none of the kept events, whatever
`from` it gives. Nor does it end anything: a subscription to that key already open, on this
connection or another, carries on until the backend ends it (below) or access is taken away.

## Ending a subscription (backend to platform)

A backend that takes away a member's access to a key ends their subscription to it at once:

```
POST <BB_PLATFORM_URL>/bb/revoke
Authorization: Bearer <BB_APP_TOKEN>
Content-Type: application/json

{ "topic": "thread", "key": "th_123", "member": "mem_9", "message": "This thread is private now." }
```

- Answered only as `/bb/publish` is: on the loopback address, with the backend's own token,
  for a topic of the API it serves, with a key if and only if the topic takes one.
- `member` is optional: without it, everyone's subscriptions to that address end (a thread was
  deleted, say). `message` is optional, at most 200 characters.
- Every matching subscription, on every connection, ends at once with this event, and nothing
  more of that address reaches it:

  ```
  data: {"type":"ended","topic":"app.bb.agents/thread/th_123","error":{"name":"Forbidden","message":"This thread is private now."}}
  ```

  The connection and the member's other subscriptions carry on: this is not being signed out.
  A subscribe of theirs to that address still waiting for the backend's answer is refused, even
  if the answer is yes.

- The answer, `200` with `{ "ended": <how many> }`, comes once they have ended. So to keep
  someone from hearing what comes next: end their subscription, then publish.
- It ends what is open; whether they may subscribe again is the topic's `keys`. On an `ask`
  topic the backend now says no; on an `any` topic they may subscribe again at once.

## A raw route

A raw route is a path prefix an app declares (`"raw": [{ "prefix": "/echo", ... }]`). The
platform checks the caller and then gets out of the way.

```
ANY /api/w/<workspace>/raw/<app-id>/<prefix>/<rest>      frontend to platform
ANY /bb/raw/<prefix>/<rest>                              platform to backend, with BB-Caller
```

The checks are those of page 2 with two differences: the route is found by app id and longest
matching prefix (a prefix matches the path itself or the path followed by `/`), and there is no
input check. `private` means only that app's own frontend;
`public` means any app that lists the app's API in `uses` (or has `"*"` there). In the caller
token, `op` is `raw:<prefix>`. One sign-in (or one token that acts as a person, page 2) may hold
at most 100 raw connections (responses still streaming and WebSockets) open at once; the next is
refused with `429 TooManyConnections`.

Method, path after the prefix, query string, request headers (except `Authorization`, `Cookie`,
`Host`, `Expect` and every `Tailscale-...` header) and body go through unchanged, and so do the status, headers and body of
the answer. A response that streams, server-sent events included, is not buffered. Exceptions, all for
safety:

- `OPTIONS` under `/api/` is a browser's preflight: the platform answers it (allowing any
  origin, the method asked for and the headers asked for) and never passes it on.
- Hop-by-hop headers (`Connection`, `Transfer-Encoding` and the like, and any header a
  `Connection` header names) are not passed either way, and a `BB-Caller` sent by the frontend
  is replaced by the platform's.
- A request with `Expect: 100-continue` gets its `100 Continue` from the platform once the checks
  pass; the backend gets the body without the header.
- The answer gets `Access-Control-Allow-Origin: *` (a frame's origin is opaque), and these
  headers from the backend are dropped, because each would change how a browser treats the
  platform's whole address: `Set-Cookie` (a backend cannot set cookies there),
  `Clear-Site-Data` (nor end the member's sign-in), `Strict-Transport-Security`, `Alt-Svc`,
  `NEL`, `Report-To`, `Reporting-Endpoints` and `Service-Worker-Allowed`; and those a proxy in
  front of the platform would act on (`X-Accel-Redirect`, `X-Sendfile`,
  `X-Lighttpd-Send-File`). A backend may pass on
  what something else produced (a dev server on a machine, say), so this does not rely on the
  backend being careful.

### WebSockets

A browser cannot put a header on a WebSocket, so the frame token travels as a subprotocol:

```js
new WebSocket(url, ["bb.v1", "bb.token." + token]);
```

The upgrade must be a WebSocket handshake: `GET`, a `Sec-WebSocket-Key`,
`Sec-WebSocket-Version: 13`, and no body; anything else is `InvalidInput`, and an upgrade
anywhere but a raw route is `UnknownOperation`. The platform reads the token from the
`bb.token.` entry and does the checks. It then sends the upgrade on to the backend at
`/bb/raw/<prefix>/<rest>`, with the `BB-Caller` header and `Sec-WebSocket-Protocol: bb.v1` in
place of the frontend's list, and reads the backend's answer. Only a `101` that chooses `bb.v1`
goes on, and the browser gets a `101` of the platform's making with `Upgrade`, `Connection` and
the backend's `Sec-WebSocket-*` headers, nothing else (no cookie). Any other answer, or none
within 10 seconds, is `502 BackendFailed` and both connections are closed, so nothing more
written on the browser's connection reaches the backend. After the `101` the platform passes the
connection's bytes both ways without reading a frame. If a check fails, the upgrade is refused
with the status of page 2 and the platform's error body.

## Open routes

An open route is a path prefix an app's backend serves to callers that are not a member: a
computer's daemon pairing with the app, a picture or a page loaded by `<img>`, `<video>` or
`<iframe>` with a link the app signed itself, a person's browser coming back from another site's
sign-in. The platform checks nobody. It is the one place where something that is not a member
reaches a backend, and where a backend's bytes are served on the platform's own address to a
browser that holds a member's cookie, so what passes is narrow and fixed.

An app declares them in its manifest (page 1), not in its catalog: they are not part of the API
other apps call.

```json
"backend": { "start": "node src/main.ts", "open": ["/computers", "/pages", "/oauth"] }
```

```
ANY <BB_PUBLIC_URL>/open/<app-id>/<prefix>/<rest>      anyone to platform
ANY /bb/open/<prefix>/<rest>                           platform to backend, no BB-Caller
```

A backend is told its own base in `BB_OPEN_URL` (`<BB_PUBLIC_URL>/open/<app-id>`), and the
platform's public address in `BB_PUBLIC_URL` (page 2), so that it can hand out a link or tell a
daemon where to connect. The route is found as a raw route's is (app id, longest matching
prefix). A prefix follows the rule for a raw route's.

**What is checked.** The `Host` is one the platform answers to and the path is in plain form, as
for every request. Nothing else of page 2 applies: no token, no member, no permission. Calls,
subscriptions and raw routes keep all seven checks; nothing here changes them, and nothing an
open route is sent counts as a frame token or a caller token.

**The path.** A backend gets the path as it came, in plain form as every request's is (page 2:
no `.` or `..` segment, no `//`, `;` or `\`, no escape of a character that needs none), and the
platform refuses, with `400 InvalidInput`, a path that holds an escaped `/`, `\` or NUL (`%2F`,
`%5C`, `%00`, in either case). So a backend that decodes the path once before it routes it sees
no separator the platform did not see; one that decodes it twice would (`%252F` is `%2F`, then
`/`), and must not. Other escapes (`%20`) are passed as they are. The query is
passed as it is.

**What goes to the backend.** Method, the path after the prefix, the query, the body, and the
request's headers except `Cookie`, `Host`, `BB-Caller`, `Expect`, every `Tailscale-...` header
and the hop-by-hop ones. `OPTIONS` goes too, except on a route that says `crossOrigin`
(below), whose preflights the platform answers itself.
`Authorization` does go through: the app checks its own tokens (a daemon's, say), unless it
holds one of the platform's own, however it is written (any scheme, any case, any spacing): a
token the platform signed (a frame token or a caller token, expired or not) or a backend's
`BB_APP_TOKEN`; then it is dropped. A WebSocket's subprotocols are filtered the same way (below),
and on a request that is not a WebSocket handshake no `Sec-WebSocket-*` header goes at all.
Those are the channels the platform scrubs, because they are where its own tokens travel; it
cannot know what an app's own header, the query or the body holds, and passes them as they are.
The member's cookie never goes, nor does anything that says
who is signed in (`Tailscale-User-Login` and the rest, which `tailscale serve` sets and anyone on
the machine can forge): the backend must treat every caller as a stranger. What it is told of the
stranger is where they connected from: `BB-Remote-Address`, set by the platform to the address
its own limits count (below: the connection's, or with `BB_BOX_TRUST_PROXY` the one the proxy
saw), with whatever the caller sent under that name removed, here and on every other route (a
raw route or a call never gets one). So an app can bound what one caller does (pairing attempts
per address, say) on an address nobody but the platform chose. Count it as the platform does: an
IPv6 address by its `/64` (app-kit's `addressKey`). Behind a proxy on this machine
(`tailscale serve`, Caddy, nginx) every connection is the proxy's, so without
`BB_BOX_TRUST_PROXY=1` every caller is `127.0.0.1` and a bound per address is one bound for all;
the setting is off by default, since with it anyone on this machine can say where they come
from. A body may be at
most 1 MB, or what the route's manifest entry says (`maxBodyBytes`, page 1, up to 64 MB): a
larger `Content-Length` is `InvalidInput` naming the limit; a chunked body that passes it is
cut off. The body goes to the backend as it arrives, never held whole by the platform, so a
backend can read an upload as a stream, and the request holds one of its address's places
(above) until the body is all written to the backend and the answer is done. A body must have
arrived within 30 seconds, like any; on a route that takes more than 1 MB, the body may take
up to 10 minutes as long as no 30 seconds pass without a byte. Past either, `408 TimedOut`,
or, if the backend's answer has started, the connection is cut. On such a route the same 10
minutes cover the backend too: a backend that has not taken the body and begun its answer 10
minutes after the request began (it stopped reading, or took it all and never answers) is cut
off, and the caller is answered `502 BackendUnavailable`, so the place is given back. On any
other route the backend has 60 seconds from when the request has all come to begin its answer,
as for a call, then the same refusal (a WebSocket, once open, has no such limit). An answer
that ends while the body is still coming stops the upload. The platform holds these deadlines:
a backend's own server must not cut a request sooner (Node's `requestTimeout` is 5 minutes by
default; app-kit's `serve` turns it off), or an upload on a slow link fails in the backend
whatever the platform allows.

**What comes back.** Only these of the backend's headers, once the hop-by-hop ones (and any its
`Connection` names) are gone: `Content-Type`, `Content-Length`, `Content-Encoding`,
`Content-Disposition`, `Content-Language`, `Content-Range`, `Accept-Ranges`, `Cache-Control`,
`ETag`, `Last-Modified`, `Expires`, `Vary`, `Location`, `Retry-After`, `Content-Security-Policy`,
`X-Robots-Tag`, `X-Frame-Options`, `X-Request-Id`, and `WWW-Authenticate` when it is a
well-formed list of `Bearer` challenges and nothing else. The list may grow, one named header at a time, when an app needs one; a
header nobody named never passes. `WWW-Authenticate` with any other scheme (`Basic`, `Digest`,
`Negotiate`) is dropped: the browser would answer it with a sign-in dialog of its own, on the
platform's name; so is one that is not a list of challenges at all. Every other `X-...` header is dropped too, among them those a proxy in front of
the platform acts on (`X-Accel-Redirect`, `X-Accel-Expires`, `X-Accel-Buffering`,
`X-Sendfile`). Everything else is dropped: `Set-Cookie` and `Clear-Site-Data` (the
member's sign-in is the platform's), `Strict-Transport-Security`, `Alt-Svc`, `NEL`, `Report-To`,
`Reporting-Endpoints` (each would change how the browser treats the whole address), every
`Access-Control-*` the backend sends (whether another site's page may read a route is the
manifest's word, below, and the platform's alone), `Service-Worker-Allowed`, `Link`,
`Refresh`. Then the platform adds, to every answer, its own included:

- `Content-Security-Policy: sandbox <the frame's flags>`, every flag of page 4 ("What a frame
  may do") and no other, as on the wire now: `sandbox allow-scripts allow-forms allow-downloads
  allow-modals allow-pointer-lock allow-popups allow-popups-to-escape-sandbox`. It is a header
  of its own beside any the backend sent (a browser applies every policy it is given, so the
  backend can only make it stricter), unless the backend's `Connection` named its policy. Whatever renders from an open route, an HTML page, an
  SVG with a script, a page opened in a tab of its own, runs with an opaque origin: it cannot
  read the platform's cookie, act as the shell, or reach another app. No page served here can
  register a service worker either: only a document of the platform's own origin could.
- `X-Content-Type-Options: nosniff`, and `Content-Type: application/octet-stream` when the
  backend gave none, so that nothing is read as a type the backend did not name.
- `Cache-Control: no-store` when the backend gave none. A backend that serves something that
  does not change (a picture behind a signed link) may say `private, max-age=...`.

A redirect (`Location`) is passed as it is: an OAuth return sends the browser on into the app
(`/a/<app-id>/...`), and a sign-in may start by sending it to another site. A backend must not
redirect to an address it was given without checking it, or the platform's address becomes a
way to send people anywhere. `Content-Disposition` is passed too: `attachment` is how a file is
downloaded rather than shown.

**A route a page may read.** An app's page runs in a sandboxed frame, so its origin is opaque,
and to a browser every open route is another site's: by default it can only show one (`<img>`,
`<video>`, `<iframe>`) or send to one blind (`fetch` with `mode: "no-cors"`), never read the
answer, see an upload's progress, or send a type a form could not. A manifest entry with
`"crossOrigin": true` (page 1) makes that route readable by a page of any origin:

- The platform answers every `OPTIONS` on that route (a preflight) itself, `204`, whether or
  not the backend is up, and the backend never sees it:
  `Access-Control-Allow-Methods: GET, HEAD, POST`,
  `Access-Control-Allow-Headers: Content-Type, Range`, `Access-Control-Max-Age: 7200`. A
  preflight takes no body (one with a body is `400 InvalidInput`), counts against the limits
  below like any request, and holds its place until its answer is written.
- Every final HTTP answer on the route, the backend's (a `HEAD`, a `304` included) and the
  platform's own refusals alike (`400` for a body too large, `404`, `408`, `429`, `502`),
  carries `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers: Content-Length,
  Content-Range, Content-Disposition, Retry-After`. A WebSocket handshake, accepted or refused,
  carries none: there is no CORS for WebSockets.
- Never `Access-Control-Allow-Credentials`: a request with credentials is refused by the
  browser. The backend's own `Access-Control-*` are dropped here too: the declaration is the
  whole of it.

This is safe to offer because an open route never receives the member's cookie (above): a page
of another site that reads such a route learns nothing it could not fetch with no browser at
all. It changes one thing. On a server that only members' networks reach (a tailnet, a LAN), a
site with no other way in could not fetch an open route; but any site open in a member's
browser can now read a `crossOrigin` route's answers, from the member's network. So a route
that says `crossOrigin` must answer nothing without proof in the request itself, a signature
in the link or a token the app gave, never on the strength of where the request came from. Do
Code's signed links are such proof.

**Limits.** Per remote address: at most 50 open-route requests and WebSockets open at once
(`BB_BOX_OPEN_PER_ADDRESS` sets another number, from 1 to 256: every daemon on this machine
dials from the loopback address, and without `BB_BOX_TRUST_PROXY` so does everyone behind a
proxy, so loopback is not let off the limit; the setting raises it for all), and
at most 200 requests in a burst, refilled at 20 a second. Across every address: at most 256
open at once (each takes two of the platform's file descriptors, and the members must always
have theirs), and at most 10,000 addresses remembered, a quiet one forgotten to make room. Past
any of these, `429 TooManyRequests` with `Retry-After`. A request holds its place until both its
answer and its body are done (the body written on to the backend, not only received); a
WebSocket until it closes. A refused handshake is closed by the platform, the caller's side
too after a second.

The remote address is the connection's. The platform listens on loopback only, so behind a
proxy every caller is the proxy: then set `BB_BOX_TRUST_PROXY=1`, and for a connection from
this machine the platform takes the last address of `X-Forwarded-For`, which is the one the
proxy saw. `tailscale serve` sets the header to the caller's address; Caddy's `reverse_proxy`,
and nginx with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`, add it at the end.
Without the setting the header chooses nothing (anyone on the machine could write it). An
entry that is not an address is ignored. An IPv6 address counts as its `/64`, the block one
subscriber is usually given, however it is written; an IPv4 address mapped into IPv6
(`::ffff:192.0.2.7`) counts as the IPv4 address. Nothing else is shared with the members' limits.

**WebSockets.** A WebSocket handshake (as for a raw route: `GET`, a key, version 13, no body),
with no token and any subprotocols, which go to the backend as offered, but for any that is one
of the platform's tokens itself and any that starts `bb.token.` (that prefix is the platform's:
an app's own subprotocol never uses it), with `Authorization` as for HTTP.
Only a `101` whose subprotocol, if any, is one that was offered goes on, and the browser or
daemon gets a `101` of the platform's making with the backend's `Sec-WebSocket-*` headers (but
those its `Connection` names) and nothing else. A backend that answers the handshake with a `4xx` refuses it: the caller gets that
status with the platform's error body (`Refused`, `from: "app"`); any other answer, or none in
10 seconds, is `502 BackendFailed`. After the `101`, bytes pass both ways unread.

The platform answers a route it does not know with `404 UnknownOperation`, a backend that is
not running with `502 BackendUnavailable`, and these refusals carry the same headers as any
answer here: so do its `400`, `408`, `417` (an `Expect` other than `100-continue`), `429` and
`500`, on HTTP and on a refused WebSocket handshake alike (`429` with `Retry-After`), and none
carries `Access-Control-*`. (The `100 Continue` and `101` that open the way are the platform's
own, with nothing of the backend's but, on a `101`, its `Sec-WebSocket-*` lines.)

What an open route is not: a way to serve the app's frontend (that is `/apps/<app-id>/`), or a
place for a member's own calls (those carry a frame token and the seven checks).

## When access is taken away

The platform keeps a list of everything a member has open: event connections, raw responses and
WebSockets. When a member is removed, signs out, or their session ends, it closes all of them at
once, toward the frontend and toward the backend. An event connection closed this way ends with
`data: {"type":"closed","error":{"name":"Unauthenticated",...}}`. The frame token's five-minute
life is not what ends a connection; this is. A session that ends on its own (it expires) is
noticed within five seconds.

Removal ends the member's sessions and account first and closes what is open after. Everything
that opens registers in the list first and checks access after, so whichever order a removal
and an open run in, the open does not survive it. An event connection told it is closed whose
reader does not take the last event within two seconds is cut off.

A backend needs no code for this. It publishes as before, and for a raw route it sees its
connection close, as when a browser tab closes.
