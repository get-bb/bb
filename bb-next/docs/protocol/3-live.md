# Protocol 3: streams and raw routes

The platform has one mechanism for anything that stays open: it checks the caller as on page 2,
then passes bytes through until one side closes, and closes it itself when the caller loses
access. A declared stream is that mechanism plus a description in the catalog.

## A declared stream

It is called like any operation (page 2, both hops), with the same checks, and the same error
answers if a check fails before the stream starts. On success the answer is
`200`, `Content-Type: text/event-stream`:

```
id: 41
data: {"type":"tick","count":41}

id: 42
data: {"type":"tick","count":42}

: ping
```

- Each event is one `data:` line holding one JSON object with a `type`.
- `id:` is the event's **position**: an opaque string, in order. A reader keeps the last one.
- To resume, call again with `?from=<position>` on the URL. The backend then sends only events
  after that position. If it can no longer do that (the position is too old), it answers with
  the declared error `PositionGone`, and the reader loads its page again and starts fresh.
- A stream may also start from a position that a query handed back, so that a page and the
  stream that follows it have no gap between them.
- A line starting with `:` is a keep-alive. The backend, or the platform if the backend is
  silent, sends one at least every 15 seconds.
- If the backend fails mid-stream, the last thing sent is
  `event: error` with `data: {"error":{...}}` in the shape of page 2, then the stream ends.
- The platform does not parse or validate events. It forwards them as they arrive, without
  buffering.

A frontend reads a stream with `fetch` and a body reader, not with `EventSource`, because the
call is a `POST` with a bearer token.

## A raw route

A raw route is a path prefix an app declares (`"raw": [{ "prefix": "/echo", ... }]`). The
platform checks the caller and then gets out of the way.

```
ANY /api/w/<workspace>/raw/<app-id>/<prefix>/<rest>      frontend to platform
ANY /bb/raw/<prefix>/<rest>                              platform to backend, with BB-Caller
```

The checks are those of page 2 with two differences: the route is found by app id and longest
matching prefix, and there is no input check. `private` means only that app's own frontend;
`public` means any app that lists the app's API in `uses`. In the caller token, `op` is
`raw:<prefix>`.

Method, path after the prefix, query string, request headers (except `Authorization`, `Cookie`
and `Host`) and body go through unchanged, and so do the status, headers and body of the answer.
A response that streams is not buffered.

### WebSockets

A browser cannot put a header on a WebSocket, so the frame token travels as a subprotocol:

```js
new WebSocket(url, ["bb.v1", "bb.token." + token])
```

The platform reads the token from the `bb.token.` entry, does the checks, answers the upgrade
with `bb.v1`, and opens a WebSocket to the backend at `/bb/raw/<prefix>/<rest>` with the
`BB-Caller` header. It then copies frames both ways. If a check fails, the upgrade is refused
with the status of page 2.

## When access is taken away

The platform keeps a list of every open stream, raw response and WebSocket, by member. When a
member is removed, signs out, or their session ends, it closes all of theirs at once, toward the
frontend and toward the backend. A stream closed this way ends with the `Unauthenticated` error
event. The frame token's five-minute life is not what ends a connection; this is.

A backend needs no code for this. It sees its connection close, as when a browser tab closes.
