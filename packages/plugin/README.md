# Plugin contracts (private experiment)

This workspace is not published. Keep using `@get-bb/plugin-sdk` for V1
and the shipped Context preview. See the [redesign](../../docs/plugin-sdk-framework/design.md)
for the target and the [roadmap](../../docs/plugin-sdk-framework/roadmap.md)
for the remaining runtime proofs.

A contract export should import neither its server nor its UI:

```ts
import { defineService, event, method, state } from "@get-bb/plugin";
import * as v from "valibot";

export const Tasks = defineService(
  "tasks",
  {
    list: state({
      id: v.string(),
      input: v.object({ page: v.number() }),
      output: v.array(v.string()),
    }),
    create: method({ input: v.string(), output: v.string() }),
    changed: event(v.object({ id: v.string() })),
  },
  { version: "2.0.0", range: "^2" },
);
```

`describeServices({ inject: [Tasks] })` produces the data-only build
manifest. The version belongs to the **contract**, not the package that
implements it. The defaults are server, 1.0.0 and a caret range starting at
the declared version. Use Standard Schema v1 validators with JSON Schema
export support or synchronous Valibot schemas. Local operations and app
slots stay in process. A type-only signature cannot check their semantics.

For a keyed state member, refresh the member alone or the member plus
one ID segment. Use `encodeURIComponent` on the ID exactly once, so
`get/task_a%2Fb` addresses `task_a/b`. IDs must be nonempty strings that
validate synchronously without transformation. An ID names every filter
and page of that ID, not other IDs with the same prefix. Event names are
not refresh paths. Only the provider may refresh.
