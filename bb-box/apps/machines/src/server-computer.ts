/**
 * The computer bb box runs on, as one more computer running the daemon. As soon as there is an
 * owner in the workspace (Machines follows who joins, so the one who signs up on a fresh server is
 * seen at once), it makes the machine's record, owned by the owner. At every start it runs the
 * daemon bundle here and hands it what any computer gets: a one-time token to enroll with (or,
 * where the daemon kept its token from the start before, nothing), and the address of Machines'
 * open routes, on loopback. From there the machine is like any other: listed, shared, made
 * read-only and removed by the same rules. Removed, it is not made again.
 *
 * While its daemon starts, a list asked with `settle` (what an app asks before it decides that
 * a person has no computer, as Agents does for a thread) is answered once the computer is
 * online, at most `STARTING_MS` from the daemon's first start: a person who signs up and sends at
 * once has her command run here. After that it is answered at once, the computer offline if it
 * is, as any other.
 *
 * The daemon keeps everything of its own in `server-daemon/` in Machines' data folder (its config,
 * jobs, log and audit; `BB_BOX_DAEMON_DIR`), nothing under the user's home: not `~/.agents`, where
 * Agents' own daemon may live, nor `~/.bb-box`, where one paired with another bb box may. It
 * runs as the user who started bb box, so every command run on this machine does.
 *
 * **A stop of bb box leaves nothing of it running.** The daemon is a process group of its own,
 * so the platform's stop does not end it before Machines is done with it. Machines, stopping,
 * tells it to stop its commands, jobs and terminals and exit (`SIGUSR2`, not a frame: by then
 * the platform may have closed its connection): each job's log ends "[Stopped when the server
 * stopped.]" and its end is written down, which the app that watched it is told at the next
 * start. It waits for that at most `STOP_ALL_MS`, then kills the daemon, whose worker ends with
 * it. The daemon stops the jobs it started (its record, `jobs-started` in its folder), not every
 * folder of its jobs: so it is done in a moment. A Machines that ended without stopping (killed)
 * ends the daemon it left at its next start, by its process id (`SIGTERM`): its commands and
 * terminals end, its jobs carry on.
 *
 * **Turned off** (`BB_MACHINES_SERVER_COMPUTER=0`, for a server where an agent's commands should
 * not run at all), the computer bb box runs on is none of the machines: nothing is enrolled for
 * it and no daemon is started, and `settle` is answered at once. A record made while it was on is
 * kept, with its name, sharing and the threads that work there, offline and saying why
 * (`offWords`), so that turned on again it is the same computer: its daemon carries on with the
 * token it kept. While it is off nothing runs there: every call about it is refused with those
 * words (`operations.ts`), its token connects nothing and its enroll token enrolls nothing
 * (`links.ts`), and what a start before this one left running is stopped as Machines starts,
 * jobs included: the daemon left over is told to stop everything (`SIGUSR2`, each job's log
 * ending "[Stopped when the server stopped.]") and killed if it has not in `STOP_ALL_MS`, then
 * any job still running from its record (one whose daemon was killed outright) is stopped, its
 * log ending with `OFF_WHY`. The ends of watched jobs are told when it is on again, as after any
 * stop. Its owner may still rename, share or remove it.
 */
import { followJoins, members } from "@bb-box/app-kit";
import { nodeJobs } from "@bb-box/agents-computers/jobs";
import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  closeSync,
} from "node:fs";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import { Links } from "./links.ts";
import { Settings } from "./settings.ts";
import { newId, Store } from "./store.ts";
import { tell } from "./told.ts";

/** The record's name, unless a computer already answers to it. */
const NAME = "server";
/** How long after its daemon first starts a list with `settle` waits for the computer. */
export const STARTING_MS = 20_000;
/** How long the daemon has, when Machines stops, to stop everything and exit. */
const STOP_ALL_MS = 6_000;

/**
 * Why nothing runs on the server's own computer while it is turned off, in words that start with
 * its name: what a call about it is refused with, and what a page says of it.
 */
export const offWords = (name: string) =>
  `${name} is the computer bb box runs on, and this server is set to run no commands there (BB_MACHINES_SERVER_COMPUTER=0).`;
/** What ends the log of a job stopped because the server's computer is turned off. */
const OFF_WHY =
  "Stopped: this server is set to run no commands on its own computer.";
const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms).unref());

export interface ServerComputerShape {
  /**
   * Answered at once, unless the server's computer is starting and `sees` says the caller sees
   * it: then once it is online, or `STARTING_MS` after its daemon first started.
   */
  readonly settle: (sees: (machineId: string) => boolean) => Promise<void>;
}

export class ServerComputer extends Context.Service<
  ServerComputer,
  ServerComputerShape
>()("machines/ServerComputer") {
  static readonly layer = Layer.effect(
    ServerComputer,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const store = yield* Store;
      const links = yield* Links;
      const folder = join(settings.dataDir, "server-daemon");
      const pidFile = join(folder, "pid");
      const built = existsSync(settings.serverDaemon);
      let stopping = false;
      let child: ChildProcess | undefined;
      /** When its daemon first started, in this start of Machines. */
      let firstRun: number | undefined;

      /** The machine's id, its record made now where there is an owner and none was made. */
      const machineId = async (): Promise<string | undefined> => {
        const made = store.meta("server");
        if (made !== undefined)
          return store.machine(made) === undefined ? undefined : made;
        const owner = await members().then(
          (all) => all.find((member) => member.role === "owner"),
          () => undefined,
        );
        if (owner === undefined || stopping) return undefined;
        // Two looks at once make one record.
        return store.transaction(() => {
          const since = store.meta("server");
          if (since !== undefined)
            return store.machine(since) === undefined ? undefined : since;
          const id = newId("mch");
          const taken = (name: string) =>
            store.get(
              "select id from machine where name = ? collate nocase",
              name,
            ) !== undefined;
          let name = NAME;
          for (let n = 2; taken(name); n++) name = `${NAME}-${n}`;
          store.run(
            "insert into machine (id, name, owner, server, created_at) values (?, ?, ?, 1, ?)",
            id,
            name,
            owner.id,
            Date.now(),
          );
          store.setMeta("server", id);
          tell(store, id);
          return id;
        });
      };

      /** The daemon a start before this one left running (its process outlived it), if any. */
      const leftOver = () => {
        try {
          const pid = Number(readFileSync(pidFile, "utf8"));
          const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
          return command.includes(settings.serverDaemon) ? pid : undefined;
        } catch {
          // None, or not ours.
          return undefined;
        }
      };
      /** A daemon left by a start before this one is ended: its commands and terminals end. */
      const endLeftOver = () => {
        const pid = leftOver();
        try {
          if (pid !== undefined) process.kill(pid, "SIGTERM");
        } catch {
          // Gone since.
        }
      };

      /**
       * Turned off: what a start before this one left running here is stopped, jobs included.
       * The daemon is told to stop everything, and killed if it has not in `STOP_ALL_MS`; then the
       * jobs on its record still running (their daemon killed outright) are stopped by their
       * process groups. Its folder, and the token it kept, stay for when it is on again.
       */
      const stopEverything = async () => {
        const pid = leftOver();
        if (pid !== undefined) {
          console.error(
            "The server's computer is turned off (BB_MACHINES_SERVER_COMPUTER=0): its daemon from before is told to stop everything it runs.",
          );
          try {
            process.kill(pid, "SIGUSR2");
          } catch {
            // Gone already.
          }
          const until = Date.now() + STOP_ALL_MS;
          while (leftOver() === pid && Date.now() < until) await sleep(100);
          if (leftOver() === pid) {
            console.error(
              "The server's computer's daemon did not stop in time: it is killed.",
            );
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // Gone since.
            }
          }
        }
        if (!existsSync(join(folder, "jobs-started"))) return;
        await nodeJobs({
          home: folder,
          root: join(folder, "jobs"),
          resolve: (target) => target,
          record: join(folder, "jobs-started"),
        })
          .stopAll(OFF_WHY)
          .catch((error: unknown) =>
            console.error(
              `The server's computer's jobs could not all be stopped: ${String(error)}`,
            ),
          );
      };

      if (!settings.serverComputer) {
        yield* Effect.promise(stopEverything);
        return ServerComputer.of({ settle: async () => {} });
      }

      const run = (id: string) => {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const config = (() => {
          try {
            return JSON.parse(
              readFileSync(join(folder, "daemon.json"), "utf8"),
            ) as {
              server?: string;
              computerId?: string;
            };
          } catch {
            return undefined;
          }
        })();
        // What it kept still leads here: it carries on. Otherwise it enrolls, as any computer.
        const carryOn =
          config?.server === settings.localOpenUrl && config.computerId === id;
        // What the platform told Machines is not for what runs on the machine.
        const own = Object.entries(process.env).filter(
          ([name]) => !name.startsWith("BB_") && name !== "PORT",
        );
        const env: Record<string, string | undefined> = {
          ...Object.fromEntries(own),
          BB_BOX_DAEMON_DIR: folder,
          BB_BOX_SERVER: settings.localOpenUrl,
          BB_BOX_DAEMON_STOP_ALL_WHY: "Stopped when the server stopped.",
          ...(carryOn ? {} : { BB_BOX_ENROLL_TOKEN: links.enrollToken(id) }),
        };
        const log = openSync(join(folder, "daemon.log"), "a", 0o600);
        let started: ChildProcess;
        try {
          started = spawn(process.execPath, [settings.serverDaemon], {
            env,
            stdio: ["ignore", log, log],
            // Not stopped with Machines' group: Machines ends it, after it has stopped its work.
            detached: true,
          });
        } finally {
          closeSync(log);
        }
        child = started;
        if (started.pid !== undefined)
          writeFileSync(pidFile, String(started.pid));
        const at = Date.now();
        let over = false;
        const again = (why: string) => {
          if (over) return;
          over = true;
          if (child === started) child = undefined;
          if (stopping) return;
          console.error(
            `The server's computer's daemon ${why}; see ${join(folder, "daemon.log")}.`,
          );
          // Started again, after a pause where it ended at once.
          void sleep(Date.now() - at < 10_000 ? 5000 : 1000).then(() => {
            if (!stopping && store.machine(id) !== undefined) start(id);
          });
        };
        started.on("error", (error) =>
          again(`could not be started (${error.message})`),
        );
        started.on("exit", (code) => again(`ended (${code ?? "signal"})`));
      };

      /**
       * Its daemon run, or, where that fails (its folder cannot be made, say), the computer left
       * offline and the reason in the log: never Machines brought down with it.
       */
      const start = (id: string) => {
        try {
          run(id);
        } catch (error) {
          console.error(
            `The server's computer's daemon could not be started, so it is offline: ${(error as Error).message}`,
          );
        }
      };

      const lookFailed = (error: unknown) => {
        console.error(
          `The server's computer could not be looked for: ${String(error)}`,
        );
        return undefined;
      };

      /** The machine, its daemon started the first time there is one. */
      const look = async () => {
        if (!built) return undefined;
        const id = await machineId();
        if (id !== undefined && firstRun === undefined && !stopping) {
          firstRun = Date.now();
          start(id);
        }
        return id;
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (!built) {
            console.error(
              `The daemon is not built (${settings.serverDaemon}), so this computer is not one of the machines: run pnpm build.`,
            );
            return () => {};
          }
          endLeftOver();
          if (store.meta("server") !== undefined) {
            void look().catch(lookFailed);
            return () => {};
          }
          // No owner yet: the first to sign up is, and is seen as they join.
          const unfollow = followJoins({
            onJoined: async () => {
              for (let attempt = 0; !stopping && attempt < 10; attempt++) {
                const id = await look().catch(lookFailed);
                if (id !== undefined || store.meta("server") !== undefined)
                  return unfollow();
                await sleep(500);
              }
            },
          });
          return unfollow;
        }),
        (unfollow) =>
          Effect.promise(async () => {
            stopping = true;
            unfollow();
            const running = child;
            if (running === undefined) return;
            const exited = new Promise<void>((resolve) => {
              if (running.exitCode !== null || running.signalCode !== null)
                return resolve();
              running.once("exit", () => resolve());
            });
            running.kill("SIGUSR2");
            const ended = await Promise.race([
              exited.then(() => true),
              sleep(STOP_ALL_MS).then(() => false),
            ]);
            if (!ended) {
              console.error(
                "The server's computer's daemon did not stop in time: it is killed.",
              );
              running.kill("SIGKILL");
            }
          }),
      );

      return ServerComputer.of({
        settle: async (sees) => {
          const id = await look().catch(lookFailed);
          if (id === undefined || firstRun === undefined || !sees(id)) return;
          const left = firstRun + STARTING_MS - Date.now();
          if (left > 0 && !links.online(id)) await links.whenOnline(id, left);
        },
      });
    }),
  );
}
