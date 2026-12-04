/**
 * Runs every installed app's backend (docs/protocol/2-calls.md, hop 2): starts it with its
 * environment on a free port, waits for `GET /bb/health`, starts it again when it exits (waiting
 * longer after each quick failure), and prefixes its output with the app's id.
 *
 * Each backend runs under supervise.ts, which ends the backend and all it started when the
 * platform stops it or when the platform dies, however it dies. The supervisor leads the process
 * group they all run in, so the platform knows the group from the start and kills it itself
 * whenever the supervisor stops answering or is gone.
 */
import { Context, Effect, Layer } from "effect";
import { type ChildProcess, spawn } from "node:child_process";
import {
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { type App, Apps } from "./apps.ts";
import { Db } from "./db.ts";
import { backendEnvironment } from "./environment.ts";
import { CannotStart } from "./errors.ts";
import { privateDir, privateFiles } from "./files.ts";
import { Settings } from "./settings.ts";

// supervise.js beside a built main.js (the package), supervise.ts in the repository.
const supervisor = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".js") ? "./supervise.js" : "./supervise.ts",
    import.meta.url,
  ),
);

/**
 * The key every app's secret is made from (docs/protocol/2-calls.md, "An app's secret"): 32
 * random bytes, made on first start and kept in `app-secrets.key` in the platform's data
 * folder, beside the signing key and never in an app's own folder.
 */
const appSecretsKey = (dataDir: string): Buffer => {
  const file = join(dataDir, "app-secrets.key");
  let text: string;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new CannotStart(
        `${file} cannot be read: ${(error as Error).message}`,
      );
    }
    text = randomBytes(32).toString("base64url");
    writeFileSync(file, text, { mode: 0o600, flag: "wx" });
  }
  const key = Buffer.from(text, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== text) {
    throw new CannotStart(
      `${file} is malformed: it is not a key of 32 bytes in base64url. Every app's secret comes from it: put back the one that was there, or move it away to make new secrets (what apps sealed with the old ones can no longer be opened).`,
    );
  }
  // Others could read it: it is made the platform's alone, and that is said, since a key put
  // there by hand (a well-formed one that is not the one the platform made) is not detected.
  const mode = statSync(file).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    process.stdout.write(
      `${file} could be read by others (mode ${mode.toString(8)}); it is now the platform's alone (600). If it is not the key that was there, every app's secret is a new one.\n`,
    );
  }
  privateFiles(file);
  return key;
};

/** One app's secret: the same on every start, another for every app and every data folder. */
const appSecret = (key: Buffer, appId: string) =>
  Buffer.from(
    hkdfSync("sha256", key, Buffer.alloc(0), `bb-box app secret\0${appId}`, 32),
  ).toString("base64url");

/** Set by a second Ctrl-C (or SIGTERM): backends are stopped at once, now or when they stop. */
let atOnce = false;
const stopNowHooks = new Set<() => void>();
/** Stops every backend at once, and any that is stopped from now on (main.ts). */
export const stopNow = () => {
  atOnce = true;
  for (const now of stopNowHooks) now();
  return stopNowHooks.size > 0;
};

/**
 * Where an app's backend stands: `running` once the platform routes calls to it (it answered
 * `GET /bb/health`), with `start` naming that start of it (new each time it is routed again, and
 * after the platform restarts); `stopped` before that and once it has exited.
 */
export type BackendState =
  | { readonly state: "running"; readonly start: string }
  | { readonly state: "stopped" };

export interface BackendsShape {
  /** The port of the app's backend while it is running and healthy. */
  readonly port: (appId: string) => number | undefined;
  /** The app whose running backend was given this `BB_APP_TOKEN`. */
  readonly appForToken: (token: string) => App | undefined;
  /**
   * Resolves once the start of a backend that was given this `BB_APP_TOKEN` is routed calls
   * (true, at once if it is already), or once that start has ended without being routed, or the
   * token is no backend's (false).
   */
  readonly whenRouted: (token: string) => Promise<boolean>;
  /** Where the app's backend stands now. */
  readonly state: (appId: string) => BackendState;
  /**
   * Runs `listener` each time a backend is routed or stops after it was (not while the platform
   * stops). Returns a function that stops it.
   */
  readonly onChange: (
    listener: (appId: string, state: BackendState) => void,
  ) => () => void;
  /** Called when a start of an app's backend ends, routed or not (`onChange` only if routed). */
  readonly onEnded: (listener: (appId: string) => void) => () => void;
  /**
   * Aborted as the platform stops answering (`stopCalls`, front.ts's close): a request to a
   * backend in flight then ends at once, rather than hold the server's drain for its 20 s.
   */
  readonly stopping: AbortSignal;
  readonly stopCalls: () => void;
  /**
   * Stops every backend (once; the layer's end waits for the same stop), each given the time
   * its app asked for: the front door asks as it begins to close, and closes once they have
   * ended, so that what they ask of it while they stop is answered "The platform is stopping."
   */
  readonly stopAll: () => Promise<void>;
}

export class Backends extends Context.Service<Backends, BackendsShape>()(
  "bb-box/Backends",
) {
  static readonly layer = Layer.effect(
    Backends,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const apps = yield* Apps;
      const db = yield* Db;
      const workspace = db.get<{ id: string }>("select id from workspace")!.id;
      const taken = new Set<number>();
      const installed = apps.all.map((app) => app.id);
      const listeners = new Set<(appId: string, state: BackendState) => void>();
      // Names each start that is routed: new for this run of the platform, then counted.
      const epoch = randomBytes(4).toString("hex");
      let starts = 0;
      const changed = (appId: string, state: BackendState) => {
        for (const listener of listeners) {
          try {
            listener(appId, state);
          } catch (error) {
            process.stderr.write(
              `A backend's change was not passed on: ${String(error)}\n`,
            );
          }
        }
      };
      const endedListeners = new Set<(appId: string) => void>();
      const ended = (appId: string) => {
        for (const listener of endedListeners) {
          try {
            listener(appId);
          } catch (error) {
            process.stderr.write(
              `A backend's end was not passed on: ${String(error)}\n`,
            );
          }
        }
      };
      const lifecycle = {
        changed,
        ended,
        nextStart: () => `${epoch}.${(++starts).toString(36)}`,
      };
      // A key it cannot use is one sentence at start (main.ts), as the signing key's is.
      const secretsKey = yield* Effect.sync(() =>
        appSecretsKey(settings.dataDir),
      );
      const backends = yield* Effect.acquireRelease(
        Effect.sync(() =>
          apps.all
            .filter((app) => app.backend !== undefined)
            .map((app) => {
              const dataDir = join(settings.dataDir, "apps", app.id);
              privateDir(join(settings.dataDir, "apps"));
              mkdirSync(dataDir, { recursive: true, mode: 0o700 });
              const backend = new Backend(
                app,
                taken,
                settings.port,
                installed,
                lifecycle,
                {
                  BB_APP: app.id,
                  BB_WORKSPACE: workspace,
                  BB_PLATFORM_URL: settings.loopbackUrl,
                  BB_PUBLIC_URL: settings.publicUrl,
                  BB_OPEN_URL: `${settings.publicUrl}/open/${app.id}`,
                  BB_JWKS_URL: `${settings.loopbackUrl}/.well-known/jwks.json`,
                  BB_DATA_DIR: dataDir,
                  BB_APP_SECRET: appSecret(secretsKey, app.id),
                },
              );
              void backend.start();
              return backend;
            }),
        ),
        (all) => Effect.promise(() => stopAll(all)),
      );
      /**
       * Stops every backend, each given the time its app asked for, once: the front door asks
       * first (so its door still answers them while they stop), and this layer's end waits for
       * the same stop.
       */
      let stoppingAll: Promise<void> | undefined;
      const stopAll = (all: ReadonlyArray<Backend>) =>
        (stoppingAll ??= (async () => {
          const stopping = Promise.all(all.map((backend) => backend.stop()));
          // Ctrl-C (or SIGTERM) again stops them at once.
          const now = () => all.forEach((backend) => backend.stopNow());
          stopNowHooks.add(now);
          if (atOnce) now();
          // Said once, if any is still stopping after a second: who is being waited for.
          const said = setTimeout(() => {
            const left = all.filter((backend) => backend.running);
            if (left.length === 0) return;
            const longest = Math.max(
              ...left.map((backend) => backend.app.backend!.stopSeconds),
            );
            process.stdout.write(
              `Waiting up to ${longest} s for ${left.map((backend) => backend.app.name).join(", ")} to stop. ` +
                `Press Ctrl-C again to stop now.\n`,
            );
          }, 1000);
          try {
            await stopping;
          } finally {
            clearTimeout(said);
            stopNowHooks.delete(now);
          }
        })());
      // A last resort if the process exits without the scope closing: the supervisors also
      // notice their stdin closing.
      const onExit = () => backends.forEach((backend) => backend.kill());
      process.on("exit", onExit);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => process.off("exit", onExit)),
      );
      const backendForToken = (token: string) => {
        const given = createHash("sha256").update(token).digest();
        return backends.find((backend) => {
          if (backend.appToken === undefined) return false;
          const held = createHash("sha256").update(backend.appToken).digest();
          return timingSafeEqual(given, held);
        });
      };
      const stopping = new AbortController();
      return Backends.of({
        stopping: stopping.signal,
        stopCalls: () => stopping.abort(),
        stopAll: () => stopAll(backends),
        port: (id) =>
          backends.find((backend) => backend.app.id === id)?.readyPort,
        appForToken: (token) => backendForToken(token)?.app,
        whenRouted: (token) =>
          backendForToken(token)?.whenRouted ?? Promise.resolve(false),
        state: (id) => {
          const backend = backends.find((one) => one.app.id === id);
          return backend?.readyPort !== undefined &&
            backend.routedStart !== undefined
            ? { state: "running", start: backend.routedStart }
            : { state: "stopped" };
        },
        onChange: (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        onEnded: (listener) => {
          endedListeners.add(listener);
          return () => void endedListeners.delete(listener);
        },
      });
    }),
  );
}

interface Lifecycle {
  readonly changed: (appId: string, state: BackendState) => void;
  readonly ended: (appId: string) => void;
  readonly nextStart: () => string;
}

class Backend {
  readyPort: number | undefined;
  /** `BB_APP_TOKEN` for the current start: new on every start (docs/protocol/3-live.md). */
  appToken: string | undefined;
  /** Resolves, for the current start, as `BackendsShape.whenRouted` says. */
  whenRouted: Promise<boolean> | undefined;
  /** The name of the start that is routed now. */
  routedStart: string | undefined;
  private readonly lifecycle: Lifecycle;
  private child: ChildProcess | undefined;
  private stopped = false;
  private delay = 500;
  private timer: NodeJS.Timeout | undefined;
  readonly app: App;
  private readonly taken: Set<number>;
  private readonly platformPort: number;
  /** Every installed app's id: another app's own variables are not this one's. */
  private readonly installed: ReadonlyArray<string>;
  private readonly env: Record<string, string>;

  constructor(
    app: App,
    taken: Set<number>,
    platformPort: number,
    installed: ReadonlyArray<string>,
    lifecycle: Lifecycle,
    env: Record<string, string>,
  ) {
    this.lifecycle = lifecycle;
    this.app = app;
    this.taken = taken;
    this.platformPort = platformPort;
    this.installed = installed;
    this.env = env;
  }

  async start() {
    if (this.stopped) return;
    let port: number;
    try {
      port = await freePort(this.platformPort + 1, this.taken);
    } catch (error) {
      log(this.app.id, `${(error as Error).message} Trying again in 5s.`);
      this.timer = setTimeout(() => void this.start(), 5000);
      return;
    }
    if (this.stopped) return this.taken.delete(port) && undefined;
    const startedAt = Date.now();
    const appToken = randomBytes(32).toString("base64url");
    this.appToken = appToken;
    let routed = (_yes: boolean) => {};
    this.whenRouted = new Promise<boolean>((resolve) => (routed = resolve));
    const stopMs = String(this.app.backend!.stopSeconds * 1000);
    const child = spawn(
      process.execPath,
      [supervisor, "--stop-ms", stopMs, "--", this.app.backend!.start],
      {
        cwd: this.app.dir,
        // Only what page 2 allows of the platform's own environment.
        env: backendEnvironment(
          process.env,
          this.app.id,
          this.app.backend!.env,
          { ...this.env, PORT: String(port), BB_APP_TOKEN: appToken },
          this.installed,
        ),
        stdio: ["pipe", "pipe", "pipe"],
        // The supervisor leads a process group of its own, which the backend joins: its id is
        // the supervisor's, known now, before the backend runs.
        detached: true,
      },
    );
    this.child = child;
    prefix(child.stdout!, process.stdout, this.app.id);
    prefix(child.stderr!, process.stderr, this.app.id);
    let exited = false;
    const gone = (code: number | null) => {
      if (exited) return;
      exited = true;
      // The supervisor is gone, however it went: nothing it ran outlives it, and the backend is
      // never started again beside an earlier one.
      killGroup(child);
      const wasRouted = this.readyPort !== undefined;
      this.readyPort = undefined;
      this.routedStart = undefined;
      routed(false);
      if (this.appToken === appToken) {
        this.appToken = undefined;
        this.whenRouted = undefined;
      }
      this.taken.delete(port);
      this.child = undefined;
      // What that start held open is over, whether or not it was ever routed.
      this.lifecycle.ended(this.app.id);
      if (this.stopped) return;
      if (wasRouted) this.lifecycle.changed(this.app.id, { state: "stopped" });
      this.delay =
        Date.now() - startedAt > 30_000
          ? 500
          : Math.min(this.delay * 2, 30_000);
      log(
        this.app.id,
        `exited (code ${code}); starting it again in ${this.delay / 1000}s`,
      );
      this.timer = setTimeout(() => void this.start(), this.delay);
    };
    child.on("exit", gone);
    child.on("error", (error) => {
      // The supervisor could not be started at all: this app only, and it is tried again.
      log(this.app.id, `could not be started: ${error.message}`);
      if (child.pid === undefined) gone(null);
    });
    // A health answer counts only for the child that is running now.
    const current = () => !exited && !this.stopped && this.child === child;
    const deadline = Date.now() + 30_000;
    while (current() && Date.now() < deadline) {
      if ((await healthy(port)) && current()) {
        this.readyPort = port;
        const start = this.lifecycle.nextStart();
        this.routedStart = start;
        log(this.app.id, `ready on 127.0.0.1:${port}`);
        routed(true);
        this.lifecycle.changed(this.app.id, { state: "running", start });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (current()) {
      log(this.app.id, "did not answer /bb/health within 30s; stopping it");
      child.kill("SIGTERM");
    }
  }

  kill() {
    this.child?.kill("SIGTERM");
  }

  /** Whether its process is still running. */
  get running() {
    return this.child !== undefined && this.child.exitCode === null;
  }

  /** Ends it at once: the supervisor kills the backend's whole group. */
  stopNow() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.child?.stdin?.write("now\n");
  }

  /**
   * Stops it: SIGTERM, and the app's stop time (`backend.stopSeconds`) before the supervisor
   * kills it; past that and two seconds more, at once.
   */
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    const child = this.child;
    if (child === undefined || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const grace = this.app.backend!.stopSeconds * 1000 + 2000;
      const now = setTimeout(() => child.stdin?.write("now\n"), grace);
      // The supervisor did not end the group in time (it is wedged, say): the group itself.
      const force = setTimeout(() => killGroup(child), grace + 1000);
      child.once("exit", () => {
        clearTimeout(now);
        clearTimeout(force);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }
}

/**
 * The last resort: the supervisor's whole group, the supervisor too, at once. Its id stays the
 * group's while anything is in it, even once the supervisor has exited.
 */
const killGroup = (child: ChildProcess) => {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // Nothing is left in it.
  }
};

const log = (id: string, line: string) =>
  process.stdout.write(`[${id}] ${line}\n`);

const prefix = (
  from: NodeJS.ReadableStream,
  to: NodeJS.WritableStream,
  id: string,
) =>
  createInterface({ input: from }).on("line", (line) =>
    to.write(`[${id}] ${line}\n`),
  );

const healthy = async (port: number) => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/bb/health`, {
      signal: AbortSignal.timeout(1000),
      redirect: "manual",
    });
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    return false;
  }
};

/**
 * The first port from `from` that nothing listens on and no other backend of ours holds, marked
 * as held. One search at a time, so two backends starting together do not pick the same port.
 */
let searching: Promise<unknown> = Promise.resolve();
const freePort = (from: number, taken: Set<number>) => {
  const search = searching.then(async () => {
    for (let port = from; port < Math.min(from + 200, 65536); port++) {
      if (taken.has(port)) continue;
      const free = await new Promise<boolean>((resolve) => {
        const server = createServer();
        server.once("error", () => resolve(false));
        server.listen(port, "127.0.0.1", () =>
          server.close(() => resolve(true)),
        );
      });
      if (free) {
        taken.add(port);
        return port;
      }
    }
    throw new Error(`No free port from ${from}.`);
  });
  searching = search.catch(() => undefined);
  return search;
};
