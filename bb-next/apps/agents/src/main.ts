/**
 * The Agents backend, started by the platform as `node src/main.ts` with the environment of
 * docs/protocol/2-calls.md. Its resources open in order and close in reverse when the platform
 * stops it (SIGTERM): the HTTP server stops taking calls, then pi closes (a checkpoint: a reply it
 * cuts short is asked for again at the next start), then publishing stops, then the store.
 *
 * Once the server listens (so `/bb/health` answers and the platform sees it ready), what an
 * earlier run left is taken up: events stored but not published, and threads with unanswered
 * messages, a few at a time.
 *
 * If pi's harness ends on its own (a storage error), the backend exits 1 so the platform starts it
 * again; so it does on a promise that fails with no handler (last-resort.ts).
 *
 * `BB_AGENTS_IDLE_MS`: how long a model may send nothing before its run is aborted (120000).
 */
import { serve } from "@bb-next/app-kit";
import { NodeRuntime } from "@effect/platform-node";
import { Cause, Effect, Exit } from "effect";
import { mkdirSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { openAgent } from "./agent.ts";
import { agentsApi } from "./api.ts";
import { handlers } from "./handlers.ts";
import { exitOnUnhandledRejection } from "./last-resort.ts";
import { makeLive } from "./live.ts";
import { chooseModel } from "./model.ts";
import { Store } from "./store.ts";

const dataDir = process.env["BB_DATA_DIR"] || ".";
const idleMs = Number(process.env["BB_AGENTS_IDLE_MS"]) || undefined;

exitOnUnhandledRejection();

const program = Effect.gen(function* () {
  mkdirSync(dataDir, { recursive: true });
  const store = yield* Effect.acquireRelease(
    Effect.sync(() => new Store(join(dataDir, "agents.sqlite"))),
    (store) => Effect.sync(() => store.close()),
  );
  const live = yield* Effect.acquireRelease(
    Effect.sync(() => makeLive({ store })),
    // Aborts what is on the wire and waits for it, before the store closes.
    (live) => Effect.promise(() => live.close()),
  );
  const model = chooseModel(process.env);
  const agent = yield* Effect.acquireRelease(
    Effect.promise(() =>
      openAgent({ dataDir, store, live, model, ...(idleMs === undefined ? {} : { idleMs }) }),
    ),
    (agent) => Effect.promise(() => agent.close()),
  );
  const server = yield* Effect.acquireRelease(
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
  if (!server.listening) yield* Effect.promise(() => once(server, "listening"));
  void live.recover();
  void agent.recover().catch((error: unknown) => console.error("Recovery failed:", error));
  // Runs until stopped, or until pi ends after a storage error: then everything closes in order
  // and the process exits 1, the platform starts it again, and the start-up pass takes up what
  // was left. (Serving on with a dead harness would answer every call 500, and look healthy.)
  const error = yield* Effect.promise(() => agent.failed);
  return yield* Effect.die(error);
}).pipe(Effect.scoped);

NodeRuntime.runMain(program, {
  teardown: (exit, onExit) =>
    onExit(Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1),
});
