# app-kit

For apps written in TypeScript, so they do not hand-write the protocol (`docs/protocol/`). Plain
TypeScript: nothing it exports is an Effect type. An app in another language does without it.

## Declare an API

```ts
import { defineApi, mutation, query, s } from "@bb-next/app-kit";

export const helloApi = defineApi({
  name: "app.bb.hello",
  permissions: {
    read: { title: "Read greetings", grantedTo: "member" },
    admin: { title: "Change the greeting", grantedTo: "owner" },
  },
  operations: {
    whoami: query({ permission: "read", input: s.object({}), output: s.object({ name: s.string() }) }),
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

## Serve it (backend)

```ts
import { AppError, serve } from "@bb-next/app-kit";

serve(helloApi, {
  whoami: (input, caller) => ({ name: caller.name }),
  greet: ({ greeting }) => {
    if (greeting.includes("shut up")) throw new AppError("TooRude", "That greeting is too rude.");
    return { greeting };
  },
});
```

Publish, typed from the declaration, and serve raw routes:

```ts
import { publish } from "@bb-next/app-kit";
await publish(helloApi, "counter", undefined, { type: "count", value: 3 });

serve(helloApi, handlers, {
  raw: {
    "/echo": {
      http: (request, response, caller, path) => response.end("hi"), // path is what follows /echo
      websocket: (socket, caller) => socket.on("message", (data) => socket.send(data)),
    },
  },
});
```

It listens on `PORT` (127.0.0.1), answers `GET /bb/health`, and verifies the caller token of
every call before the handler runs (signed by a key from `BB_JWKS_URL`, not expired, `aud` is
`BB_APP`, `op` is this operation); anything else is answered `401`. Handlers get a typed input
and the caller (`id`, `name`, `email`, `role`, `workspace`, `app`, `via`). A raw route is verified the same way, with `op` `raw:<prefix>`. A thrown `AppError`
whose name the operation declares is answered `422`; anything else `500`.

## Call it (frontend in a frame)

```ts
import { BbError, connect } from "@bb-next/app-kit/frontend";
import type { HelloApi } from "./api.ts";

const bb = await connect(); // bb.me, bb.app, bb.home, bb.workspaces, bb.path
const hello = bb.api<HelloApi>("app.bb.hello");
try {
  await hello.call("greet", { greeting: "Hi" });
} catch (error) {
  if (error instanceof BbError) console.log(error.name, error.message); // "Forbidden", ...
}
bb.navigate("/sandbox"); // the shell's address follows
bb.onNavigate((path) => show(path)); // back and forward
bb.setTitle("Hello");
```

Subscribe first, then read; and use raw routes with the frame token:

```ts
const stop = await hello.subscribe("counter", undefined, (event) => show(event.value), {
  onGone: () => readAgain(),
});
const { value } = await hello.call("count", {});
const ticks = await bb.raw().fetch("/echo/ticks"); // a streamed answer
const socket = await bb.raw().socket("/echo"); // subprotocols "bb.v1" and "bb.token.<token>"
```

All subscriptions share the frame's one event connection, which reconnects and resubscribes from
the last position seen; `onGone` runs when that position is no longer kept.

`connect` does the handshake of page 4: `ready` with a MessagePort, then everything over it. Calls refresh the frame token when it is within a minute
of expiring, and once more when a call answers `Unauthenticated`. Keep the route in memory:
WebKit refuses `history.pushState` in a sandboxed frame.
