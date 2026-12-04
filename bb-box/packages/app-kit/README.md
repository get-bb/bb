# app-kit

For apps written in TypeScript, so they do not hand-write the protocol (`docs/protocol/`). Plain
TypeScript: nothing it exports is an Effect type. An app in another language does without it.

## Declare an API

```ts
import { defineApi, mutation, query, s } from "@bb-box/app-kit";

export const helloApi = defineApi({
  name: "app.bb.hello",
  permissions: {
    read: { title: "Read greetings", grantedTo: "member" },
    admin: { title: "Change the greeting", grantedTo: "owner" },
  },
  operations: {
    whoami: query({
      permission: "read",
      input: s.object({}),
      output: s.object({ name: s.string() }),
    }),
    greet: mutation({
      permission: "admin",
      input: s.object({ greeting: s.string({ maxLength: 80 }) }),
      output: s.object({ greeting: s.string() }),
      errors: ["TooRude"],
    }),
  },
});
export type HelloApi = typeof helloApi;
```

An operation that takes long text may declare a larger input than the 256 KB every call has, up
to 2 MB: `mutation({ ..., maxInputBytes: 1024 * 1024 })`. `serve` reads that much too.

Topics and raw routes are declared beside operations:

```ts
topics: {
  counter: topic({ permission: "read", keyed: false, events: { count: s.object({ value: s.integer() }) } }),
},
raw: { "/echo": { permission: "read", visibility: "private" } },
```

`s` builds schemas in the schema language of page 1 (`string`, `number`, `integer`, `boolean`,
`null`, `literal`, `enum`, `array`, `object`, `oneOf`, `optional`), and each carries its
TypeScript type. `catalogOf(helloApi)` is the catalog to write as `api.json`; see
`apps/hello/scripts/catalog.ts`.

The other way, for a backend in plain JavaScript whose `api.json` is written by hand (the
starter's, `packages/starter`): `apiOf(JSON.parse(readFileSync("api.json", "utf8")))` is the API
that `serve`, `publish` and `call` take. app-kit for such an app is two single files that
`pnpm build` makes, one for a backend and one for a page (`packages/starter/dist/kit`).

## Serve it (backend)

```ts
import { AppError, serve } from "@bb-box/app-kit";

serve(helloApi, {
  whoami: (input, caller) => ({ name: caller.name }),
  greet: ({ greeting }) => {
    if (greeting.includes("shut up"))
      throw new AppError("TooRude", "That greeting is too rude.");
    return { greeting };
  },
});
```

Publish, typed from the declaration, and serve raw routes:

```ts
import { publish } from "@bb-box/app-kit";
await publish(helloApi, "counter", undefined, { type: "count", value: 3 });
// Rejects if the platform refuses it, or has not answered in 10 s (or `timeoutMs`):
await publish(
  helloApi,
  "counter",
  undefined,
  { type: "count", value: 4 },
  { timeoutMs: 2000 },
);

serve(helloApi, handlers, {
  raw: {
    "/echo": {
      http: (request, response, caller, path) => response.end("hi"), // path is what follows /echo
      websocket: (socket, caller) =>
        void socket.on("message", (data) => socket.send(data)),
    },
  },
});
```

As it loads, app-kit takes `BB_APP_TOKEN` out of `process.env`, so that no process the backend
starts (an agent's shell, say) inherits it; `publish` uses it, and `appToken()` gives it to a
backend that calls the platform itself.

It takes `BB_APP_SECRET` out the same way. `appSecret()` gives it: the app's own secret, the
same on every start, kept by the platform apart from the app's data folder. Derive a key for each
use from it rather than use it as it is:

```ts
import { hkdfSync } from "node:crypto";
import { appSecret } from "@bb-box/app-kit";
const sealing = Buffer.from(
  hkdfSync("sha256", appSecret(), "", "my-app sign-ins", 32),
);
```

It listens on `PORT` (127.0.0.1), answers `GET /bb/health`, and verifies the caller token of
every call before the handler runs (signed by a key from `BB_JWKS_URL`, not expired, `aud` is
`BB_APP`, `op` is this operation); anything else is answered `401`. Handlers get a typed input
and the caller (`id`, `name`, `email`, `role`, `workspace`, `app`, `via`). A raw route is verified the same way, with `op` `raw:<prefix>`. A thrown `AppError`
whose name the operation declares is answered `422`; anything else `500`.

Open routes (page 3, "Open routes") are for callers that are not a member: a computer's daemon,
a picture in an `<img>` by a link the app signed, the return from another site's sign-in. The
manifest declares them (`"backend": { "open": ["/computers"] }`), and `serve` takes their
handlers. Nothing is verified, and the handler's `caller` is always `null`: whatever it trusts, it
checks itself. A WebSocket handler (open or raw) may be async; what it throws or rejects with
closes that socket with `1011`, and the backend carries on.

```ts
serve(api, handlers, {
  open: {
    "/computers": {
      http: (request, response, caller, path) => response.end("..."), // caller: null
      allow: (request) => request.headers.authorization === `Bearer ${token}`, // else 401
      websocket: (socket, caller, path, request) => socket.send("hello"), // may be async
    },
  },
});
```

The backend's public base for them is `BB_OPEN_URL` (`<BB_PUBLIC_URL>/open/<app-id>`).

Who connected is the one thing the platform says of an open route's caller, in a header it sets
and that no caller can (page 3): `remoteAddress(request)`. Bound what one caller may do by
`addressKey(address)`, which counts an IPv6 address by its `/64`, as the platform's own limits
do. Behind `tailscale serve` or another proxy on the same machine it is the proxy's address for
everyone unless the platform runs with `BB_BOX_TRUST_PROXY=1`.

```ts
import { addressKey, remoteAddress } from "@bb-box/app-kit";

const key = addressKey(remoteAddress(request) ?? "unknown");
if ((waiting.get(key) ?? 0) >= 5) return tooMany(response);
```

A request body on an open route is at most 1 MB, unless its manifest entry says more, up to
64 MB: `"open": ["/pages", { "prefix": "/uploads", "maxBodyBytes": 26214400 }]`. The body
reaches `http` as it arrives (read `request` as a stream; the platform does not hold it).
`"crossOrigin": true` in the same form lets a page of any origin read the route's answers, the
app's own page among them (its frame is sandboxed, so its origin is opaque): `fetch` the bytes
of a file, or `XMLHttpRequest` an upload with progress. The platform answers the preflight; the
handler never sees `OPTIONS` there and sends no `Access-Control-*` of its own. Such a route must
answer nothing without proof in the request itself, such as a signed link.

A keyed topic may say who may subscribe to which key: `keys: "own"` (only the member's own id,
checked by the platform) or `keys: "ask"` (the backend is asked each time). `serve` answers the
asking, and `revoke` ends a member's subscription to a key at once:

```ts
topics: { thread: topic({ permission: "read", keyed: true, keys: "ask", events }) },

serve(api, handlers, {
  maySubscribe: { thread: (key, caller) => mayRead(caller.id, key) },
});
await revoke(api, "thread", "th_123", { member: "mem_9", message: "This thread is private now." });
await publish(api, "thread", "th_123", event); // mem_9 does not hear it
```

The frame hears an ended subscription as `onRefused`, and the rest carry on.

The members, for a backend: the list, and the removals, followed from a cursor the backend keeps,
so that one made while it was down still reaches it:

```ts
import { followRemovals, members } from "@bb-box/app-kit";
const everyone = await members(); // [{ id, name, email, role }]
followRemovals({
  after: savedCursor, // "0" the first time
  onRemoved: async (removed, cursor) => {
    for (const { id } of removed) await endWhatWasTheirs(id);
    await saveCursor(cursor); // if this throws, the same removals come again
  },
});
```

Each removal arrives at least once, in batches of at most 100. A cursor from another database
(the platform's data folder started again) starts from the beginning. The function
`followRemovals` returns stops following, and gives up the request waiting on the platform.
`followJoins({ after, onJoined })` follows who joined the same way, with a cursor of its own
(keep the two apart: one given to the other reads from the start): from `"0"` the members here
when the record began, the owner first, then everyone who joined since. A frame asks who is here with
`bb.members()` (below).

## Call another app (backend)

A backend calls another app's API (one in its manifest's `uses`) through the platform, for a
member or as itself with no member, and follows its topics as itself
(docs/protocol/2-calls.md, "One backend calling another"):

```ts
import { call, follow, onBackend } from "@bb-box/app-kit";
import { machinesApi } from "machines/api"; // the callee's declared API

// For a member: the one the handler serves (caller.id), or any member the app keeps.
const { output } = await call(
  machinesApi,
  "exec",
  { machine, command },
  { member: caller.id },
);
// As itself: only operations whose permission has `apps: true`.
const box = await call(machinesApi, "create", {
  kind: "local",
  owner: "app",
  requestId,
});

// Follow a topic as this app: the same reconnects, positions and onGone as a frame's subscribe.
const stop = await follow(
  machinesApi,
  "jobs",
  "docode.run-1",
  (event) => ended(event),
  {
    onGone: () => checkTheJobsAgain(), // missed events: Machines (or the platform) started again
  },
);
onBackend("app.bb.machines", (state) => note(state)); // "running" | "stopped", while following
```

`call` rejects with a `BbError` (`name`, `status`, `from`): the platform's refusals
(`Forbidden`, `UnknownMember` for a member who is not here, `BackendUnavailable`) or an error
the operation declares. It waits 70 seconds unless given `timeoutMs`; the platform gives the
callee 60. There is no cap on calls at once.

On the callee's side, a permission declared with `apps: true` is held by apps calling as
themselves, and their calls reach the handler with an `AppCaller` (`id` undefined, `app` the
calling app, `via: "app"`); the handler's type says so for exactly those operations. A call for
a member is a `Caller` with `via: "app"` and `app` the calling app; a page's has
`via: "browser"`:

```ts
permissions: { use: { title: "Use machines", grantedTo: "member", apps: true } },

serve(machinesApi, {
  create: (input, caller) => (caller.id === undefined ? forApp(caller.app) : forMember(caller.id)),
});
```

## Call it (frontend in a frame)

```ts
import { BbError, connect } from "@bb-box/app-kit/frontend";
import type { HelloApi } from "./api.ts";

const bb = await connect(); // bb.me, bb.app, bb.home, bb.workspaces, bb.path
const hello = bb.api<HelloApi>("app.bb.hello");
try {
  await hello.call("greet", { greeting: "Hi" });
} catch (error) {
  if (error instanceof BbError) console.log(error.name, error.message); // "Forbidden", ...
}
bb.navigate("/sandbox"); // the shell's address follows
bb.navigate("/thread/th_1?tab=files#m_9"); // a query and a fragment are kept too
bb.onNavigate((path) => show(path)); // back and forward
bb.setTitle("Hello");
const people = await bb.members(); // [{ id, name, email, role }], everyone here now
await bb.open("machines", "/pair"); // another app, at its own address; NotFound if not here
bb.onTheme((theme) => draw(theme)); // "light" or "dark", as the shell is
bb.onApis((workspaces) => offer(workspaces)); // an app was installed or removed: what is here now
```

A page drawn with React takes the session once and reads through a few hooks
(`@bb-box/app-kit/react`; `docs/app-page.md` has the whole page):

```tsx
<SessionProvider session={bb}>
  <App />
</SessionProvider>;

const theme = useTheme(); // for @bb-box/ui's UiProvider
const { data, error, loading, reload } = useCall(hello, "greeting", {});
const count = useLive(
  hello,
  "counter",
  undefined,
  () => hello.call("count", {}),
  (now, event) => (event.value >= now.value ? { value: event.value } : now),
);
```

Subscribe first, then read; and use raw routes with the frame token:

```ts
const stop = await hello.subscribe(
  "counter",
  undefined,
  (event) => show(event.value),
  {
    onGone: () => readAgain(),
    onRefused: (error) => showGone(error), // optional
  },
);
const { value } = await hello.call("count", {});
const ticks = await bb.raw().fetch("/echo/ticks"); // a streamed answer
const socket = await bb.raw().socket("/echo"); // subprotocols "bb.v1" and "bb.token.<token>"
```

A raw path must start with `/` and stay under the app's raw routes as the browser reads it:
`..`, `%2e%2e`, `\` or `//` in it is refused (`InvalidInput`) before the token is sent anywhere.
A raw route's redirect is not followed (it would carry the token): `fetch` answers with the
redirect itself, a response of type `opaqueredirect` in a browser.

All subscriptions share the frame's one event connection, open while there is one: it ends
when none is left (the last stopped, or refused for good), and the next `subscribe` opens
another. It reconnects (after 1 s, then 2 s, then 3 s after each failed attempt; at once when a
call reaches the platform meanwhile) and resubscribes from the last position seen, until the
person is signed out. After an attempt that could not reach the platform, the platform may have
started again with nothing of before, so every subscription is made afresh and runs `onGone`,
rather than ask from a position the
platform would refuse with a `410`. When that position is no longer kept, it
subscribes again from now and only then runs `onGone`, where the frontend reads the current state
again; events that arrive meanwhile are delivered after `onGone`. A subscription the platform
refuses for good after a reconnect (a permission taken away, say) ends with `onRefused`. One it
refuses for now (its backend cannot say yet whether you may) is tried again by itself, after 1 s
then 2 s, then 3 s each time, while the connection and the others carry on; one still
refused as signed out after a new token opens the connection again, which finds out whether the
person is. (A first `subscribe` that is refused rejects to its caller instead.) One that ends
while it is being made again is over: no `onGone`, no events, and what the platform made is
taken back. An answer that comes once its connection has ended changes nothing: the next
connection makes the subscription. A call
or raw request made while the platform cannot be reached fails with `Unavailable` (503) rather
than waiting, whether the connection failed or no new token could be had. A call that gets no
answer in 30 seconds (a connection left half open by a computer that slept, say) fails with
`Unavailable` too; `call(op, input, { timeoutMs })` sets another limit, `Infinity` none. Raw
requests and the event connection have no such limit. A call the platform answered fails with
that answer's own error, and a raw request gets the answer.

`bb.onState` follows the frame's link to the platform, so an app can say so:

```ts
bb.onState((state) => {
  // "connecting" | "live" | "reconnecting" | "signed-out"; called at once with the current one
  banner.textContent = state === "reconnecting" ? "Reconnecting..." : "";
});
```

`signed-out` arrives before the shell replaces the frame with its sign-in page (the shell waits
up to a second for the frame to take it).

`onBackend` follows the backend that serves one API, as the platform tells it (page 3, "A
backend's state"), on the event connection, which is open while the frame has a subscription:

```ts
hello.onBackend((state) => {
  // "running" | "stopped"; called at once ("running" until the platform says otherwise)
  banner.textContent = state === "stopped" ? "Hello is starting again..." : "";
});
```

When the backend is back as a new start, every subscription to its topics also runs `onGone`:
what it had not published when it stopped is lost, so the frontend reads again. A backend may
publish as soon as it starts: the platform holds what it publishes until it routes calls to it.

`connect` does the handshake of page 4: `ready` with a MessagePort, then everything over it.
Calls refresh the frame token when it is within a minute of expiring, and once more when a call
answers `Unauthenticated`. Keep the route in memory:
WebKit refuses `history.pushState` in a sandboxed frame.
