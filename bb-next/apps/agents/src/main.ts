/**
 * The Agents backend, started by the platform as `node src/main.ts` with the environment of
 * docs/protocol/2-calls.md. Its three resources open in order and close in reverse when the
 * platform stops it (SIGTERM): the HTTP server stops taking calls, then pi closes (a checkpoint: a
 * reply it cuts short is asked for again at the next start), then the store.
 */
import { serve } from "@bb-next/app-kit";
import { NodeRuntime } from "@effect/platform-node";
import { Cause, Effect, Exit } from "effect";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openAgent } from "./agent.ts";
import { agentsApi } from "./api.ts";
import { handlers } from "./handlers.ts";
import { makeLive } from "./live.ts";
import { chooseModel } from "./model.ts";
import { Store } from "./store.ts";

const dataDir = process.env["BB_DATA_DIR"] || ".";

const program = Effect.gen(function* () {
  mkdirSync(dataDir, { recursive: true });
  const store = yield* Effect.acquireRelease(
    Effect.sync(() => new Store(join(dataDir, "agents.sqlite"))),
    (store) => Effect.sync(() => store.close()),
  );
  const live = makeLive();
  const model = chooseModel(process.env);
  const agent = yield* Effect.acquireRelease(
    Effect.promise(() => openAgent({ dataDir, store, live, model })),
    (agent) => Effect.promise(() => agent.close()),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => serve(agentsApi, handlers(store, agent, live))),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
  );
  console.log(`model ${model.model.provider}/${model.model.modelId}`);
  return yield* Effect.never;
}).pipe(Effect.scoped);

NodeRuntime.runMain(program, {
  teardown: (exit, onExit) =>
    onExit(Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1),
});
