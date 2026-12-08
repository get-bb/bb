/**
 * Machines' backend, started by the platform (docs/protocol/2-calls.md). Read the layers bottom
 * to top for the order things start in; they stop in reverse: the operations, the server's
 * computer's daemon, the work, then the links, then the store.
 *
 * A member the platform removed loses their computers: each is forgotten and its daemon told
 * (`REVOKED`), which stops everything it runs, and what was shared with them one by one is
 * unshared, from a cursor kept in the store, so a removal made while Machines was down is still
 * dealt with. Their work on computers not theirs is stopped first (`Work.stop`): written down
 * before the cursor moves, done at once where the daemon is connected, and when it next
 * connects where it is not. An app can no longer act for them, so it could not stop it itself.
 */
import { followRemovals, serve } from "@bb-box/app-kit";
import { NodeRuntime } from "@effect/platform-node";
import { Context, Effect, Layer } from "effect";
import { machinesApi } from "./api.ts";
import { Links } from "./links.ts";
import { Operations } from "./operations.ts";
import { ServerComputer } from "./server-computer.ts";
import { readSettings, Settings } from "./settings.ts";
import { Store } from "./store.ts";
import { stopTelling } from "./told.ts";
import { Work } from "./work.ts";

// A setting that is refused is said in one sentence, and Machines does not start.
const settings = (() => {
  try {
    return readSettings();
  } catch (error) {
    console.error((error as Error).message);
    return process.exit(1);
  }
})();

const Machines = Operations.layer.pipe(
  Layer.provideMerge(ServerComputer.layer),
  Layer.provideMerge(Work.layer),
  Layer.provideMerge(Links.layer),
  Layer.provideMerge(Store.layer),
  Layer.provideMerge(Settings.layer(settings)),
);

const program = Effect.gen(function* () {
  const context = yield* Layer.build(Machines);
  const store = Context.get(context, Store);
  const links = Context.get(context, Links);
  const work = Context.get(context, Work);
  const server = serve(machinesApi, Context.get(context, Operations), {
    open: links.open,
    // The ends of an app's watched jobs are that app's backend's alone, as itself.
    maySubscribe: {
      jobs: (key, caller) => caller.id === undefined && caller.app === key,
    },
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
  const unfollow = followRemovals({
    after: store.meta("removals") ?? "0",
    onRemoved: async (removed, cursor) => {
      for (const { id } of removed) {
        const machines = store.all<{ id: string; owner: string | null }>(
          "select id, owner from machine",
        );
        // Their work on computers not theirs: written down before the cursor moves, done now
        // where the daemon is connected, and when it next connects where it is not.
        await Promise.allSettled(
          machines
            .filter((row) => row.owner !== id && work.working(row.id).has(id))
            .map((row) =>
              work.stop(row.id, id, "You are no longer a member here."),
            ),
        );
        // Theirs: forgotten, and each daemon stops everything, forgets its token and exits.
        for (const row of machines) if (row.owner === id) work.forget(row.id);
        // What was shared with them one by one is theirs no more.
        store.run("delete from share where member = ?", id);
      }
      store.setMeta("removals", cursor);
    },
  });
  yield* Effect.addFinalizer(() => Effect.sync(unfollow));
  // The first thing done when stopping: computers going offline as links close are not told.
  yield* Effect.addFinalizer(() => Effect.sync(stopTelling));
  return yield* Effect.never;
}).pipe(Effect.scoped);

NodeRuntime.runMain(program);
