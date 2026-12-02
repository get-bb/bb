import {
  DAYTONA_AUTO_STOP_MINUTES,
  type DaytonaClientLike,
  type DaytonaMachineLike,
  isNotFound,
} from "./lifecycle.ts";

/** The parts of a Daytona sandbox the link connector uses. The SDK's `Sandbox` satisfies it. */
export interface DaytonaLinkSandboxLike extends DaytonaMachineLike {
  id?: string;
  refreshData?(): Promise<void>;
  /** Minutes without activity after which Daytona stops it, as Daytona has it. */
  autoStopInterval?: number;
  /** Sets its last activity at Daytona to now, which puts Daytona's own stop off. */
  refreshActivity?(): Promise<void>;
  setAutostopInterval?(minutes: number): Promise<void>;
  process: {
    executeCommand(
      command: string,
      cwd?: string,
      env?: Record<string, string>,
      timeout?: number,
    ): Promise<{ result?: string; exitCode?: number }>;
  };
}

/** The parts of the Daytona client the link connector uses: the lifecycle's, and stopping. */
export interface DaytonaLinkClientLike extends DaytonaClientLike<DaytonaLinkSandboxLike> {
  stop(sandbox: DaytonaLinkSandboxLike): Promise<void>;
}

export type DaytonaLinkOptions = {
  apiKey: string;
  apiUrl?: string;
  target?: string;
  snapshot?: string;
  image?: string;
  /**
   * Minutes after its last activity at which Daytona stops a sandbox by itself. 0 is never.
   * Default `DAYTONA_AUTO_STOP_MINUTES`. See `used`.
   */
  autoStopMinutes?: number;
  /** For tests: the client to use instead of the SDK's. */
  client?: () => Promise<DaytonaLinkClientLike>;
  /** For tests: how long each thing asked of Daytona may take, instead of the times above. */
  waitMs?: number;
};

/** How the daemon is started: a command, and the environment it reads its server and token from. */
type Boot = { command: string; env: Record<string, string> };
/** Called as each step finishes, with its name, by whoever times a start. */
type Lap = (step: string) => void;

const BOOT_TIMEOUT_SECONDS = 60;
/** How long a start is asked for again while Daytona is still finishing the stop before it. */
const SETTLE_WAIT_MS = 15_000;
const SETTLE_RETRY_MS = 500;
/**
 * How long each thing asked of Daytona may take before it is given up on. Its usual times are a
 * second or two to make a sandbox and a third of a second to run the boot command: these are
 * for the day it does not answer, so that whoever waits for a sandbox is told so instead.
 */
const CREATE_WAIT_MS = 45_000;
const START_WAIT_MS = 45_000;
const FIND_WAIT_MS = 15_000;
const BOOT_WAIT_MS = 20_000;
const END_WAIT_MS = 20_000;

/** The promise's answer, or an error saying what Daytona did not answer in time. */
export function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Daytona did not ${what} within ${Math.round(ms / 1000)} seconds`)),
      ms,
    );
  });
  // What is given up on may still fail later: that is nobody's to hear.
  work.catch(() => {});
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
const isChangingState = (error: unknown) =>
  /state change in progress/i.test(error instanceof Error ? error.message : String(error));
/** Where the daemon's own output goes on the machine, for whoever has to find out why it did not dial in. */
export const DAYTONA_DAEMON_LOG = "/tmp/do-code-daemon.log";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The one command that starts the daemon on a machine and returns: the boot command, detached
 * from the call that started it, with its environment set inline so that nothing of it is left
 * in a file. Daytona's exec waits for the command it is given, and a daemon never ends.
 */
export function detachedBoot(boot: Boot): string {
  const env = Object.entries(boot.env)
    .map(([key, value]) => `${key}=${quote(value)}`)
    .join(" ");
  return `${env} nohup sh -c ${quote(boot.command)} > ${DAYTONA_DAEMON_LOG} 2>&1 < /dev/null &`;
}

/**
 * A Daytona sandbox with the daemon in it, reached through the link the daemon holds. This is
 * only how one comes to exist and is switched on and off; commands and files are the daemon's.
 * The image needs `node` and `curl`: the daemon itself is fetched from the server when it boots.
 */
export function daytonaLink(options: DaytonaLinkOptions) {
  const client =
    options.client ??
    (async () => {
      const { Daytona } = await import("@daytona/sdk");
      const daytona = new Daytona({
        apiKey: options.apiKey,
        apiUrl: options.apiUrl,
        target: options.target,
      });
      // Narrowed by hand only where the SDK overloads a method; the rest is checked by the types.
      const narrowed: DaytonaLinkClientLike = {
        get: (name) => daytona.get(name),
        create: (params) => daytona.create(params),
        start: (sandbox) => daytona.start(sandbox as Parameters<typeof daytona.start>[0]),
        stop: (sandbox) => daytona.stop(sandbox as Parameters<typeof daytona.stop>[0]),
        delete: (sandbox) => daytona.delete(sandbox as Parameters<typeof daytona.delete>[0]),
      };
      return narrowed;
    });
  let connecting: ReturnType<typeof client> | undefined;
  const connect = () => (connecting ??= client());
  const wait = (ms: number) => options.waitMs ?? ms;
  const autoStopMinutes = options.autoStopMinutes ?? DAYTONA_AUTO_STOP_MINUTES;

  /** The sandbox by the id it was made with, or undefined when Daytona has none. */
  const find = async (externalId: string) => {
    try {
      const looking = (async () => {
        const sandbox = await (await connect()).get(externalId);
        await sandbox.refreshData?.();
        return sandbox;
      })();
      return await within(looking, wait(FIND_WAIT_MS), "say whether it has the sandbox");
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  };
  const boot = async (sandbox: DaytonaLinkSandboxLike, how: Boot) => {
    const started = await within(
      sandbox.process.executeCommand(detachedBoot(how), undefined, undefined, BOOT_TIMEOUT_SECONDS),
      wait(BOOT_WAIT_MS),
      "run the command that starts the daemon",
    );
    if ((started.exitCode ?? 0) !== 0) {
      throw new Error(`The daemon could not be started on the machine: ${started.result ?? ""}`);
    }
  };

  /** Delete a sandbox, asked for again once when Daytona refuses or does not answer. */
  const discard = async (sandbox: DaytonaLinkSandboxLike) => {
    const daytona = await connect();
    const once = () => within(daytona.delete(sandbox), wait(END_WAIT_MS), "delete the sandbox");
    await once().catch(once);
  };

  return {
    async create(spec: { name: string; boot: Boot; size?: string; image?: string; lap?: Lap }) {
      const image = spec.image ?? options.image;
      const daytona = await within(connect(), wait(FIND_WAIT_MS), "load its client");
      spec.lap?.("client");
      const making = (async () => {
        const sandbox = await daytona.create({
          name: spec.name,
          autoStopInterval: autoStopMinutes,
          // Never deleted for being unused; archived instead, which a start brings back.
          autoDeleteInterval: -1,
          labels: { "do-code": spec.name },
          ...(options.snapshot !== undefined && spec.image === undefined
            ? { snapshot: options.snapshot }
            : image !== undefined
              ? { image }
              : {}),
        });
        await sandbox.waitUntilStarted?.();
        return sandbox;
      })();
      let sandbox: DaytonaLinkSandboxLike;
      try {
        sandbox = await within(making, wait(CREATE_WAIT_MS), "make a sandbox");
      } catch (error) {
        // Given up on, it may exist all the same, now or in a moment: under the name it was
        // asked for, or as what the call answers with in the end. Nobody would own it.
        making.then(discard).catch(() => {});
        const left = await find(spec.name).catch(() => undefined);
        if (left !== undefined) await discard(left).catch(() => {});
        throw error;
      }
      spec.lap?.("create");
      const externalId = sandbox.id ?? spec.name;
      try {
        await boot(sandbox, spec.boot);
        spec.lap?.("boot");
      } catch (error) {
        // A machine nobody can reach is not left to be paid for.
        await discard(sandbox).catch(() => {});
        throw error;
      }
      return { externalId };
    },
    async start(externalId: string, how: Boot, lap?: Lap) {
      const sandbox = await find(externalId);
      lap?.("find");
      if (sandbox === undefined) throw new Error("Daytona no longer has this machine");
      if (sandbox.state !== "started") {
        // Daytona says "stopped" a moment before it will take a start: one asked for in that
        // moment is refused as a state change in progress, and is asked for again.
        const until = Date.now() + SETTLE_WAIT_MS;
        const starting = (async () => {
          for (;;) {
            try {
              await (await connect()).start(sandbox);
              break;
            } catch (error) {
              if (!isChangingState(error) || Date.now() >= until) throw error;
              await new Promise((resolve) => setTimeout(resolve, SETTLE_RETRY_MS));
            }
          }
          await sandbox.waitUntilStarted?.();
        })();
        await within(starting, wait(START_WAIT_MS), "start the sandbox");
      }
      lap?.("start");
      await boot(sandbox, how);
      lap?.("boot");
    },
    async stop(externalId: string) {
      const sandbox = await find(externalId);
      if (sandbox === undefined || sandbox.state === "stopped" || sandbox.state === "archived") {
        return;
      }
      await within((await connect()).stop(sandbox), wait(END_WAIT_MS), "stop the sandbox");
    },
    /**
     * The machine is being worked on. Daytona cannot see that: what it counts as activity is a
     * call through its own API or toolbox, and everything done here travels over the daemon's
     * link, so to Daytona a sandbox is idle from the moment its daemon was started and is
     * stopped `autoStopMinutes` later with whatever runs in it. This sets its last activity to
     * now. A sandbox made with another interval (by an earlier version, say) is given this one
     * first. One that is not running is left as it is: nothing here starts a machine.
     */
    async used(externalId: string) {
      const sandbox = await find(externalId);
      if (sandbox === undefined || sandbox.state !== "started") return;
      const telling = (async () => {
        if (
          sandbox.autoStopInterval !== undefined &&
          sandbox.autoStopInterval !== autoStopMinutes
        ) {
          await sandbox.setAutostopInterval?.(autoStopMinutes);
        }
        await sandbox.refreshActivity?.();
      })();
      await within(telling, wait(FIND_WAIT_MS), "take word that the sandbox is in use");
    },
    async destroy(externalId: string) {
      const sandbox = await find(externalId);
      if (sandbox !== undefined) await discard(sandbox);
    },
    /** The end of what the daemon last wrote on the machine: why it did not dial in, if it said. */
    async daemonLog(externalId: string): Promise<string> {
      const sandbox = await find(externalId);
      if (sandbox === undefined) return "";
      const read = await within(
        sandbox.process.executeCommand(
          `tail -c 1200 ${DAYTONA_DAEMON_LOG} 2>&1; echo; pgrep -fc daemon.cjs 2>&1`,
          undefined,
          undefined,
          10,
        ),
        wait(FIND_WAIT_MS),
        "read the daemon's log",
      );
      return read.result ?? "";
    },
    async status(externalId: string): Promise<"running" | "stopped" | "missing"> {
      const sandbox = await find(externalId);
      if (sandbox === undefined || sandbox.state === "destroyed") return "missing";
      return sandbox.state === "started" ? "running" : "stopped";
    },
  };
}
