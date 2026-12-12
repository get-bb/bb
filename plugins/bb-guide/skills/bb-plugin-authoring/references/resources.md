# Context resource services

Use these only on opted-in Next entries. Import each token from
`@get-bb/plugin-sdk/next` and declare it in `inject`. Binding an ID
does not validate existence or perform I/O. Make requests in handlers
or workers once the server is listening. Only reads and operations
with signal support can be cancelled once dispatched. Do not replay
commands automatically.

## Machines (SDK 0.6.279)

```ts
import { background, definePlugin, hosts } from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: { background, machines: hosts },
  apply(ctx) {
    ctx.background.service("watch", async (run) => {
      run.effect(() =>
        ctx.machines.onChange((event) => {
          if (event.type === "reconnected") console.log("Refresh all machines");
          else console.log("Refresh", event.id);
        }),
      );
      await ctx.machines.list({ signal: run.signal });
      await run.sleep();
    });
  },
});
```

Use `hosts.byId(id).get({ includeRemoved: true })` for a removed machine.
Use `host.resume()`, `host.suspend()` or `host.reconcile()` for lifecycle
commands. CLI installs live under `host.providerCli` with `start` and
`jobs.wait({ jobId, signal })`. Machine records and lifecycle are separate
from plugin daemon calls via `ctx.remote.host(contract)`.

`onChange` returns a disposer. On `reconnected`, reread authoritative
state rather than assuming every change arrived. Keep Awake demonstrates
per-attempt cleanup, invalidation and reconciliation.
