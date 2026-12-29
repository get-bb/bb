# When several people use bb

Without a word from you, only the owner of the bb can use your plugin. Everyone
else gets "not allowed", and doesn't see its page. Agents that others write to
don't get its instructions either. Say on each member who else may use it:

```ts
import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";

const thread = z.object({ threadId: z.string() });
export const Notes = defineService("notes", {
  // whoever can see the thread, by its ID
  ofThread: state({
    id: z.string(),
    output: z.string(),
    access: { thread: "viewer" },
  }),
  // whoever can write in the thread that the input names
  add: method({ input: thread, access: { thread: "editor" } }),
  // something that each person has for themselves
  mine: state({ output: z.array(z.string()), access: "own" }),
  // everyone who uses this bb
  help: method({ output: z.string(), access: "everyone" }),
  // sent only to people who can see the thread
  changed: event(thread, { access: { thread: "viewer" } }),
});
```

The places are `thread`, `project`, `environment` and `machine`, and the roles
are `viewer`, `editor` and `admin`. bb finds the ID in the member's `id` or
`keys`, or in `threadId` or `threadIds` of the input, and so on for the others. A
command, an agent tool, a mention and an HTTP route take `access: "everyone"`.

In a call, your plugin has the rights of whoever made it. `ctx.threads.list()`
gives only the threads that this person can see. An agent has only the rights that
everyone who writes to its thread has. That also holds for work that your code
starts from the call, and for calls to other plugins.

```ts
import { People, defineService, method } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";

const Moves = defineService("moves", {
  move: method({
    input: z.object({ note: z.string(), to: z.string() }),
    output: z.string(),
    access: "everyone",
  }),
});

export default definePlugin({
  inject: [People],
  provides: [Moves],
  apply(ctx) {
    ctx.provide(Moves, {
      async move({ note, to }) {
        await ctx.people.require("editor", { project: to });
        const me = await ctx.people.me();
        return `${me?.name ?? "bb"} moved ${note}`;
      },
    });
  },
});
```

- `ctx.people.me()` is the person behind the call. It is `null` when your plugin
  works on its own. Keep what is theirs under their ID.
- `ctx.people.require(role, place)` ends the call when the person may not do it.
  Use it when the input doesn't name the place.
- `ctx.ownWork(run)` does something with your plugin's own rights, which reach
  everything. Use it to refresh a cache that all people share, and check what you
  give back.
- `ctx.people.actAs(personId, run)` does something later with the rights of one
  person, such as a schedule that they made.
- `ctx.interactions.request` says who answered, as `personId`. When you send the
  answer on yourself, do it with `actAs`, or it counts as the owner's.
- A listener and `ctx.effect` are your plugin's own work. That includes answers to
  a [hook](ask-plugins.md): the last step of a `waterfall` is for the caller again.

The UI of a plugin with a provider loads for everyone, because everyone uses its
agents and answers their forms. Its methods still need `access`.

The owner can close a plugin for everyone else, and can open one whose author said
nothing. With one person on the bb, none of this makes a difference.

## Test it

To try your plugin as somebody else, use the fake people:

```ts
const host = createFakeHost({ pluginId: "notes" });
const started = await startPlugin(plugin, { host });
const people = host.behavior.people;
const ann = people.add("Ann", { proj_1: "editor" });
await people.as(ann, () => started.service(Notes).mine());
```
