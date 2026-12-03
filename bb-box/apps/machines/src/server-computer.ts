/**
 * The computer bb box runs on, as one more computer running the daemon. The first time Machines
 * starts with an owner in the workspace, it makes the machine's record, owned by the owner. At
 * every start it runs the daemon bundle here and hands it what any computer gets: a one-time
 * token to enroll with (or, where the daemon kept its token from the start before, nothing), and
 * the address of Machines' open routes, on loopback. From there the machine is like any other:
 * listed, shared, made read-only and removed by the same rules. Removed, it is not made again.
 *
 * The daemon keeps what it is told in `server-daemon/` in Machines' data folder (not `~/.do-code`,
 * where a daemon its owner runs for something else keeps its own), and writes its log there. It
 * runs as the user who started bb box, so every command run on this machine does.
 */
import { members } from "@bb-box/app-kit";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync, closeSync } from "node:fs";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { Links } from "./links.ts";
import { Settings } from "./settings.ts";
import { newId, Store } from "./store.ts";

/** The record's name, unless a computer already answers to it. */
const NAME = "server";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref());

export const ServerComputer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* Settings;
    const store = yield* Store;
    const links = yield* Links;
    const folder = join(settings.dataDir, "server-daemon");
    const pidFile = join(folder, "pid");
    let stopping = false;
    let child: ChildProcess | undefined;

    /** The machine's id: made once, when there is an owner to own it. */
    const machineId = async (): Promise<string | undefined> => {
      for (let attempt = 0; !stopping; attempt++) {
        const made = store.meta("server");
        if (made !== undefined) return store.machine(made) === undefined ? undefined : made;
        const owner = await members().then(
          (all) => all.find((member) => member.role === "owner"),
          () => undefined,
        );
        if (owner !== undefined) {
          const id = newId("mch");
          const taken = (name: string) =>
            store.get("select id from machine where name = ? collate nocase", name) !== undefined;
          let name = NAME;
          for (let n = 2; taken(name); n++) name = `${NAME}-${n}`;
          store.transaction(() => {
            store.run(
              "insert into machine (id, name, owner, server, created_at) values (?, ?, ?, 1, ?)",
              id,
              name,
              owner.id,
              Date.now(),
            );
            store.setMeta("server", id);
          });
          return id;
        }
        // Nobody has made the owner's account yet.
        await sleep(Math.min(1000 * (attempt + 1), 5000));
      }
      return undefined;
    };

    /** A daemon left by a start before this one (its process outlived it) is ended. */
    const endLeftOver = () => {
      try {
        const pid = Number(readFileSync(pidFile, "utf8"));
        const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
        if (command.includes(settings.daemonBundle)) process.kill(pid, "SIGTERM");
      } catch {
        // None, or not ours.
      }
    };

    const run = (id: string) => {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const config = (() => {
        try {
          return JSON.parse(readFileSync(join(folder, "daemon.json"), "utf8")) as {
            server?: string;
            computerId?: string;
          };
        } catch {
          return undefined;
        }
      })();
      // What it kept still leads here: it carries on. Otherwise it enrolls, as any computer.
      const carryOn = config?.server === settings.localOpenUrl && config.computerId === id;
      // What the platform told Machines is not for what runs on the machine.
      const own = Object.entries(process.env).filter(
        ([name]) => !name.startsWith("BB_") && name !== "PORT",
      );
      const env: Record<string, string | undefined> = {
        ...Object.fromEntries(own),
        DOCODE_DAEMON_DIR: folder,
        DOCODE_SERVER: settings.localOpenUrl,
        ...(carryOn ? {} : { DOCODE_ENROLL_TOKEN: links.enrollToken(id) }),
      };
      const log = openSync(join(folder, "daemon.log"), "a", 0o600);
      child = spawn(process.execPath, [settings.daemonBundle], {
        env,
        stdio: ["ignore", log, log],
      });
      closeSync(log);
      writeFileSync(pidFile, String(child.pid ?? ""));
      const started = Date.now();
      child.on("exit", (code) => {
        child = undefined;
        if (stopping) return;
        console.error(
          `The server's computer's daemon ended (${code ?? "signal"}); see ${join(folder, "daemon.log")}.`,
        );
        // Started again, after a pause where it ended at once.
        void sleep(Date.now() - started < 10_000 ? 5000 : 1000).then(() => {
          if (!stopping && store.machine(id) !== undefined) run(id);
        });
      });
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (!existsSync(settings.daemonBundle)) {
          console.error(
            `The daemon is not built (${settings.daemonBundle}), so this computer is not one of the machines: run pnpm build.`,
          );
          return;
        }
        endLeftOver();
        void machineId().then((id) => {
          if (id !== undefined && !stopping) run(id);
        });
      }),
      () =>
        Effect.sync(() => {
          stopping = true;
          child?.kill("SIGTERM");
        }),
    );
  }),
);
