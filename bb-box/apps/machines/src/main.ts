/**
 * Machines' backend, started by the platform (docs/protocol/2-calls.md). Read the layers bottom
 * to top for the order things start in; they stop in reverse: the operations, the server's
 * computer's daemon, then the links, then the store.
 *
 * A member the platform removed loses their computers: each is forgotten and its daemon told
 * (`REVOKED`), and what was shared with them one by one is unshared, from a cursor kept in the
 * store, so a removal made while Machines was down is still dealt with. Every job an app started
 * for them is stopped first, on whichever computer it runs: an app can no longer act for them,
 * so it could not stop one itself. A computer offline then keeps it until its life runs out.
 */
import { followRemovals, serve } from "@bb-box/app-kit";
import { NodeRuntime } from "@effect/platform-node";
import { Context, Effect, Layer } from "effect";
import { machinesApi } from "./api.ts";
import { forget, Links } from "./links.ts";
import { Operations } from "./operations.ts";
import { ServerComputer } from "./server-computer.ts";
import { readSettings, Settings } from "./settings.ts";
import { Store } from "./store.ts";

const Machines = Operations.layer.pipe(
  Layer.provideMerge(ServerComputer.layer),
  Layer.provideMerge(Links.layer),
  Layer.provideMerge(Store.layer),
  Layer.provideMerge(Settings.layer(readSettings())),
);

const program = Effect.gen(function* () {
  const context = yield* Layer.build(Machines);
  const store = Context.get(context, Store);
  const links = Context.get(context, Links);
  const server = serve(machinesApi, Context.get(context, Operations), {
    open: links.open,
    // The ends of an app's watched jobs are that app's backend's alone, as itself.
    maySubscribe: { jobs: (key, caller) => caller.id === undefined && caller.app === key },
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
  const unfollow = followRemovals({
    after: store.meta("removals") ?? "0",
    onRemoved: async (removed, cursor) => {
      for (const { id } of removed) {
        const jobs = store.all<{ machine: string; scope: string; id: string }>(
          "select machine, scope, id from job where member = ?",
          id,
        );
        await Promise.allSettled(
          jobs.map((job) =>
            links.core(job.machine).job({ op: "stop", scope: job.scope, job: job.id }),
          ),
        );
        for (const row of store.all<{ id: string }>("select id from machine where owner = ?", id)) {
          forget(store, links, row.id);
        }
        // What was shared with them one by one is theirs no more.
        store.run("delete from share where member = ?", id);
      }
      store.setMeta("removals", cursor);
    },
  });
  yield* Effect.addFinalizer(() => Effect.sync(unfollow));
  return yield* Effect.never;
}).pipe(Effect.scoped);

NodeRuntime.runMain(program);
