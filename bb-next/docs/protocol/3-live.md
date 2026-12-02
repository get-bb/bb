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
  every start. It says which app is publishing; an app can publish only to topics of the API it
  serves.
- `/bb/publish` is answered only on the address backends are given: the request's `Host` must be
  exactly `127.0.0.1:<port>` and carry no `X-Forwarded-For` or `Forwarded`, so it is never
  reachable through a proxy or another name (`403` otherwise). A missing or unknown token is
  `401`; a topic the app's API does not declare is `UnknownOperation`; a malformed item, a key
  where none is taken (or none where one is), or an item over 64 KB is `InvalidInput`.
- The answer is `200` with `{ "position": "<string>" }`.
- The body may instead be several such objects, one per line, with
  `Content-Type: application/x-ndjson`, kept open for as long as the backend likes. That is how a
  reply is published as it is written, without one request per piece. Each line is published as
  soon as it has arrived. When the body ends the answer is `200` with the last position and a
  `count`; a bad line ends the request with its error, and nothing after it is published.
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
| `PositionGone` | 410 | `from` is no longer kept (below) |
| `TooManySubscriptions` | 400 | The connection already holds 100 subscriptions |

Events then arrive on the connection:

```
data: {"topic":"app.bb.agents/thread/th_123","position":"e3:42","event":{"type":"message","id":"m_9","text":"hi"}}

: ping
```

- A line starting with `:` is a keep-alive, sent every 10 seconds.
- A connection whose unsent events pass 512 KB (a reader that does not keep up) is closed, with
  no `closed` event: the frame opens a new one and subscribes again from the last position it
  saw. The platform never holds more than that for one connection.
- A frontend reads the connection with `fetch` and a body reader, not `EventSource`, because it
  is a `POST` with a bearer token.

## Positions, and missing nothing

- Every event on a topic address has a **position**: an opaque string, in order. (Today it is
  `<a number for this start of the platform>:<a count>`; nothing may rely on that.)
- The platform keeps the recent events of each address in memory (the last 1,000, or five
  minutes, whichever is less). `subscribe` with `from` replays what came after that position. If
  it is no longer kept, or the platform has restarted since, the answer is the error
  `PositionGone`.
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
`raw:<prefix>`.

Method, path after the prefix, query string, request headers (except `Authorization`, `Cookie`
and `Host`) and body go through unchanged, and so do the status, headers and body of the answer.
A response that streams, server-sent events included, is not buffered. Exceptions, all for
safety:

- `OPTIONS` under `/api/` is a browser's preflight: the platform answers it (allowing any
  origin, method and asked-for header) and never passes it on.
- Hop-by-hop headers (`Connection`, `Transfer-Encoding` and the like) are not passed either way,
  and a `BB-Caller` sent by the frontend is replaced by the platform's.
- The answer gets `Access-Control-Allow-Origin: *` (a frame's origin is opaque), and a
  `Set-Cookie` from the backend is dropped: a backend cannot set cookies on the platform's
  address.

### WebSockets

A browser cannot put a header on a WebSocket, so the frame token travels as a subprotocol:

```js
new WebSocket(url, ["bb.v1", "bb.token." + token])
```

The platform reads the token from the `bb.token.` entry and does the checks. It then sends the
upgrade on to the backend at `/bb/raw/<prefix>/<rest>`, with the `BB-Caller` header and
`Sec-WebSocket-Protocol: bb.v1` in place of the frontend's list. The backend answers the
handshake, choosing `bb.v1`, and from then on the platform passes the connection's bytes both
ways without reading a frame. If a check fails, the upgrade is refused with the status of page 2
and the platform's error body.

## When access is taken away

The platform keeps a list of everything a member has open: event connections, raw responses and
WebSockets. When a member is removed, signs out, or their session ends, it closes all of them at
once, toward the frontend and toward the backend. An event connection closed this way ends with
`data: {"type":"closed","error":{"name":"Unauthenticated",...}}`. The frame token's five-minute
life is not what ends a connection; this is. A session that ends on its own (it expires) is
noticed within five seconds.

A backend needs no code for this. It publishes as before, and for a raw route it sees its
connection close, as when a browser tab closes.
