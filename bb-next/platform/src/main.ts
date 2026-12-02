/**
 * Starts the platform: `node src/main.ts [--port <n>]`. Settings are in settings.ts.
 * SIGINT or SIGTERM stops it cleanly.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Cause, Effect, Exit, Layer } from "effect";
import { Platform } from "./server.ts";
import { readSettings, Settings } from "./settings.ts";

const settings = readSettings(process.argv.slice(2), process.env);

const program = Effect.gen(function* () {
  yield* Layer.build(Platform);
  yield* Effect.sync(() =>
    console.log(
      `bb next platform at http://${settings.host}:${settings.port} (data in ${settings.dataDir})`,
    ),
  );
  return yield* Effect.never;
}).pipe(Effect.scoped, Effect.provide(Settings.layer(settings)));

NodeRuntime.runMain(program, {
  teardown: (exit, onExit) =>
    onExit(Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1),
});
