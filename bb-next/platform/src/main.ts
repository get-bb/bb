/**
 * Starts the platform: `node src/main.ts [--port <n>]`. Settings are in settings.ts.
 * SIGINT or SIGTERM stops it cleanly, backends included.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Cause, Context, Effect, Exit, Layer } from "effect";
import { Auth } from "./auth.ts";
import { Platform } from "./server.ts";
import { readSettings, Settings } from "./settings.ts";

const settings = readSettings(process.argv.slice(2), process.env);

const program = Effect.gen(function* () {
  const context = yield* Layer.build(Platform);
  const { setupLink } = Context.get(context, Auth);
  // One write, so that whoever reads the first line also has the setup address.
  yield* Effect.sync(() =>
    process.stdout.write(
      `bb next platform at ${settings.publicUrl} (data in ${settings.dataDir})\n` +
        (setupLink === undefined ? "" : `Open ${setupLink} to make the owner's account.\n`),
    ),
  );
  return yield* Effect.never;
}).pipe(Effect.scoped, Effect.provide(Settings.layer(settings)));

NodeRuntime.runMain(program, {
  teardown: (exit, onExit) =>
    onExit(Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) ? 0 : 1),
});
