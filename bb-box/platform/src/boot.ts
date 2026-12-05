import { NodeRuntime } from "@effect/platform-node";
import { Cause, Context, Effect, Exit, Layer } from "effect";
import { createServer } from "node:net";
import { Auth, githubCallback } from "./auth.ts";
import { CannotStart } from "./errors.ts";
import { stopNow } from "./backends.ts";
import { claimDataDir, inUse } from "./lock.ts";
import { Platform } from "./server.ts";
import {
  insecureAddressWarning,
  Settings,
  type SettingsShape,
} from "./settings.ts";

const refuse = (sentence: string): never => {
  process.stderr.write(`${sentence}\n`);
  process.exit(1);
};

/** Start the real platform with parsed settings (the deadline tests supply their own). */
export async function boot(settings: SettingsShape) {
  /** Whether the platform could listen there now: the error's code if not. */
  const tryListen = (host: string, port: number) =>
    new Promise<string | undefined>((resolve) => {
      const server = createServer();
      server.once("error", (error: NodeJS.ErrnoException) =>
        resolve(error.code ?? error.message),
      );
      server.listen(port, host, () => server.close(() => resolve(undefined)));
    });

  // One platform per data folder (lock.ts), claimed before anything is opened in it.
  const holder = await claimDataDir(
    settings.dataDir,
    settings.host,
    settings.port,
  ).catch((error: Error) => refuse(error.message));
  if (holder !== undefined) refuse(inUse(settings.dataDir, holder));

  const taken = await tryListen(settings.host, settings.port);
  if (taken === "EADDRINUSE") {
    refuse(
      `Port ${settings.port} is in use by another program. ` +
        `Start with --port <n> (or PORT=<n>) to use another.`,
    );
  } else if (taken !== undefined) {
    refuse(
      `Port ${settings.port} on ${settings.host} cannot be used (${taken}).`,
    );
  }

  const program = Effect.gen(function* () {
    const context = yield* Layer.build(Platform);
    const { setupLink } = Context.get(context, Auth);
    // One write, so that whoever reads the first line also has the setup address.
    yield* Effect.sync(() =>
      process.stdout.write(
        `bb box platform at ${settings.publicUrl} (data in ${settings.dataDir})\n` +
          insecureAddressWarning(settings) +
          (settings.github === undefined
            ? ""
            : `Sign-in with GitHub is on: its OAuth app's callback address must be ${githubCallback(settings.publicUrl)}\n`) +
          (setupLink === undefined
            ? ""
            : `Open ${setupLink} to make the owner's account.\n`),
      ),
    );
    return yield* Effect.never;
  }).pipe(
    Effect.scoped,
    Effect.provide(Settings.layer(settings)),
    // Something in the data directory it cannot start with: one sentence, no stack (errors.ts).
    Effect.catchDefect((defect) =>
      defect instanceof CannotStart
        ? Effect.sync(() => {
            process.stderr.write(`${defect.message}\n`);
            cannotStart = true;
          })
        : Effect.die(defect),
    ),
  );
  let cannotStart = false;

  // A closed terminal stops it as Ctrl-C does, so the lock and the backends are freed.
  process.on("SIGHUP", () => process.kill(process.pid, "SIGTERM"));
  // With the terminal (or whatever read its output) gone, a line written is an error (EIO, EPIPE):
  // that must not end the platform before its stop is done, which would leave a backend whose
  // supervisor does not answer running, and on its port. What it says is lost, and it goes on.
  for (const stream of [process.stdout, process.stderr])
    stream.on("error", () => undefined);

  // The first Ctrl-C (or SIGTERM) stops it, giving each backend the time its app asked for; the
  // next stops the backends at once.
  let signals = 0;
  const again = () => {
    signals++;
    if (signals < 2) return;
    process.stdout.write("Stopping now.\n");
    stopNow();
  };
  process.on("SIGINT", again);
  process.on("SIGTERM", again);

  NodeRuntime.runMain(program, {
    teardown: (exit, onExit) =>
      onExit(
        !cannotStart &&
          (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause))
          ? 0
          : 1,
      ),
  });
}
