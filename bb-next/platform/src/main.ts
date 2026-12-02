/**
 * Starts the platform: `node src/main.ts [--port <n>]`. Settings are in settings.ts.
 * SIGINT or SIGTERM stops it cleanly, backends included.
 *
 * A bad setting or a port that is taken is one sentence and exit code 1, before anything starts.
 */
import { NodeRuntime } from "@effect/platform-node";
import { Cause, Context, Effect, Exit, Layer } from "effect";
import { createServer } from "node:net";
import { Auth } from "./auth.ts";
import { Platform } from "./server.ts";
import { readSettings, Settings, type SettingsShape } from "./settings.ts";

const refuse = (sentence: string): never => {
  process.stderr.write(`${sentence}\n`);
  process.exit(1);
};

const settings: SettingsShape = (() => {
  try {
    return readSettings(process.argv.slice(2), process.env);
  } catch (error) {
    return refuse((error as Error).message);
  }
})();

/** Whether the platform could listen there now: the error's code if not. */
const tryListen = (host: string, port: number) =>
  new Promise<string | undefined>((resolve) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    server.listen(port, host, () => server.close(() => resolve(undefined)));
  });

const taken = await tryListen(settings.host, settings.port);
if (taken === "EADDRINUSE") {
  refuse(
    `Port ${settings.port} is in use by another program. ` +
      `Start with --port <n> (or PORT=<n>) to use another.`,
  );
} else if (taken !== undefined) {
  refuse(`Port ${settings.port} on ${settings.host} cannot be used (${taken}).`);
}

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
