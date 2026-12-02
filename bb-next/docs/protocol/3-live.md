# Protocol 3: events and raw routes

There are two ways for something to stay live, and an app can use either or both.

- **Events.** The platform runs publish and subscribe. A backend publishes an event with one
  request; the platform delivers it to everyone subscribed who may see it. No app writes its own
  fan-out, reconnection or cleanup.
- **Raw routes.** The platform checks the caller and passes the bytes through, for an app that
  has a live protocol of its own.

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

| Name | Status | When |
|---|---|---|
| `UnknownConnection` | 404 | No such connection, or one opened by another member, sign-in or app |
| `PositionGone` | 410 | `from` is no longer kept, or its replay is too big (below) |
| `TooManySubscriptions` | 400 | The connection already holds 100 subscriptions |

Events then arrive on the connection:

```
data: {"topic":"app.bb.agents/thread/th_123","position":"e3:42","event":{"type":"message","id":"m_9","text":"hi"}}

: ping
```

- A line starting with `:` is a comment, and a reader skips it. `: ping` is a keep-alive, sent
  every 10 seconds. A bare `:` follows each burst of events, once nothing more has been written
  for 10 milliseconds: some readers (Playwright's WebKit) hand the page only the start of what
  arrives and hold the rest until more bytes come, so without it the last event of a burst
  would wait for the next keep-alive. It must arrive on its own, after the event, to do that.
- A connection whose unsent events pass 512 KB (a reader that does not keep up) is closed, with
  no `closed` event: the frame opens a new one and subscribes again from the last position it
  saw. The platform never holds more than that for one connection.
- A frontend reads the connection with `fetch` and a body reader, not `EventSource`, because it
  is a `POST` with a bearer token.
- When the platform stops, every connection simply ends, with no `closed` event: `closed` means
  access was taken away, and a stop is not that. A frame opens a new connection after a second,
  then waits twice as long after each attempt that fails (up to 30 seconds), for as long as it
  has a subscription; it subscribes again from its last positions, which are gone after a
  restart, so it reads again (below). It stops only when the shell says the person is signed
  out. app-kit does all of this.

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

In this slice, anyone who has the topic's permission bundle may subscribe to any key of it. A
later version lets the platform ask the backend about a particular key (may this person see
thread `th_123`?).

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
`public` means any app that lists the app's API in `uses`. In the caller token, `op` is
`raw:<prefix>`. One sign-in may hold at most 100 raw connections (responses still streaming and
WebSockets) open at once; the next is refused with `429 TooManyConnections`.

Method, path after the prefix, query string, request headers (except `Authorization`, `Cookie`,
`Host` and `Expect`) and body go through unchanged, and so do the status, headers and body of
the answer. A response that streams, server-sent events included, is not buffered. Exceptions, all for
safety:

- `OPTIONS` under `/api/` is a browser's preflight: the platform answers it (allowing any
  origin, the method asked for and the headers asked for) and never passes it on.
- Hop-by-hop headers (`Connection`, `Transfer-Encoding` and the like, and any header a
  `Connection` header names) are not passed either way, and a `BB-Caller` sent by the frontend
  is replaced by the platform's.
- A request with `Expect: 100-continue` gets its `100 Continue` from the platform once the checks
  pass; the backend gets the body without the header.
- The answer gets `Access-Control-Allow-Origin: *` (a frame's origin is opaque), and a
  `Set-Cookie` from the backend is dropped: a backend cannot set cookies on the platform's
  address.

### WebSockets

A browser cannot put a header on a WebSocket, so the frame token travels as a subprotocol:

```js
new WebSocket(url, ["bb.v1", "bb.token." + token])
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
