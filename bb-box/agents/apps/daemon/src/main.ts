/**
 * bb box's program for a computer (`bb-box-daemon`). Run it on one of your own machines to let
 * your threads' agents work there.
 *
 * It keeps everything of its own in one folder per bb box it is paired with,
 * `~/.bb-box/daemon/<host>-<port>/` (`folder.ts`), and nothing under `~/.agents`, where Agents'
 * own daemon may live on the same computer. Given a server, it connects to that one or to none:
 * a folder that holds another server's pairing is refused, never followed.
 *
 * The first run pairs: it prints a code and a link, you confirm while signed in, and the
 * daemon receives a token of its own. After that it keeps one outbound WebSocket open; while
 * that is connected, an agent can run commands and read and write files here.
 * Everything it does is printed and appended to an audit log. Stop the daemon to cut it off, or
 * remove the computer in the app.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DaemonCore,
  type DaemonIO,
  type TunnelSocket,
  type TunnelSocketRequest,
} from "@bb-box/agents-computers/daemon";
import { daemonFolderName } from "@bb-box/agents-computers/folder";
import {
  joinedPath,
  loginPath,
  nodeDaemonIO,
  ptyBacking,
} from "@bb-box/agents-computers/node";
import { TUNNEL_MESSAGE_CAP } from "@bb-box/agents-protocol";
import WebSocket from "ws";
import { parseArguments } from "./args.ts";
import { keepConnected } from "./connection.ts";
import { daemonFolder, sameServer } from "./folder.ts";
import { serviceFile } from "./service.ts";
import { supervise } from "./supervisor.ts";
import { RESTART_EXIT_CODE, restorePrevious, update } from "./update.ts";

declare const DAEMON_VERSION: string;
const VERSION = typeof DAEMON_VERSION === "string" ? DAEMON_VERSION : "dev";

const HOME = os.homedir();
/** Its own folder, and what is in it: settled first thing in `main` (`useFolder`). */
let CONFIG_DIR = "";
let CONFIG_PATH = "";
let AUDIT_PATH = "";
let LOG_PATH = "";
let UPDATE_PATH = "";
const useFolder = (dir: string) => {
  CONFIG_DIR = dir;
  CONFIG_PATH = path.join(dir, "daemon.json");
  AUDIT_PATH = path.join(dir, "audit.log");
  LOG_PATH = path.join(dir, "daemon.log");
  UPDATE_PATH = path.join(dir, "update.json");
};

const POLL_INTERVAL_MS = Number(process.env.BB_BOX_DAEMON_POLL_MS ?? 3_000);
/** How often a connected daemon asks whether there is a newer one. It also asks on connecting. */
const UPDATE_EVERY_MS = Number(
  process.env.BB_BOX_DAEMON_UPDATE_MS ?? 6 * 60 * 60_000,
);
/**
 * What ends each job's log when the daemon is told to stop everything, jobs included
 * (`SIGUSR2`): the host that ran it says, as the server's own computer does.
 */
const STOP_ALL_WHY =
  process.env.BB_BOX_DAEMON_STOP_ALL_WHY ||
  "Stopped: the daemon stopped everything.";
/** How long a new daemon waits for what the agent is doing here to end before it takes over. */
const UPDATE_IDLE_WAIT_MS = 15 * 60_000;

type Config = {
  server: string;
  computerId: string;
  name: string;
  token: string;
  readOnly: boolean;
  /** False when the owner switched updating off. Absent: it keeps itself up to date. */
  autoUpdate?: boolean;
  /** The hash of the token it enrolled with, so that a restart does not spend it twice. */
  enrolledWith?: string;
};

/** A refusal that trying again will not change. */
class Refused extends Error {}

/** What is remembered about updating: the version last installed, and one that would not start. */
type UpdateState = { installed?: string; bad?: string };

function loadUpdateState(): UpdateState {
  try {
    return JSON.parse(readFileSync(UPDATE_PATH, "utf8")) as UpdateState;
  } catch {
    return {};
  }
}

function saveUpdateState(state: UpdateState): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(UPDATE_PATH, `${JSON.stringify(state)}\n`);
}

const log = (message: string) =>
  console.log(`[${new Date().toISOString()}] ${message}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function loadConfig(): Config | undefined {
  try {
    const parsed = JSON.parse(
      readFileSync(CONFIG_PATH, "utf8"),
    ) as Partial<Config>;
    if (parsed.server && parsed.computerId && parsed.token && parsed.name) {
      return { readOnly: false, ...parsed } as Config;
    }
  } catch {
    // Missing or unreadable: not paired.
  }
  return undefined;
}

function saveConfig(config: Config): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
  chmodSync(CONFIG_PATH, 0o600);
}

async function post<T>(
  server: string,
  route: string,
  body: unknown,
): Promise<T> {
  const response = await fetch(`${server}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(failure.error ?? `${route} answered ${response.status}`);
  }
  return (await response.json()) as T;
}

async function pair(
  server: string,
  readOnly: boolean,
  name: string | undefined,
): Promise<Config> {
  for (;;) {
    const started = await post<{
      code: string;
      pollToken: string;
      verifyUrl: string;
    }>(server, "/api/computers/pair/start", {
      name,
      hostname: os.hostname(),
      platform: process.platform,
      home: HOME,
      readOnly,
    });
    log("This computer is not paired yet.");
    log(`Open ${started.verifyUrl}`);
    log(`and confirm the code ${started.code} while signed in. Waiting…`);
    for (;;) {
      await sleep(POLL_INTERVAL_MS);
      const result = await post<{
        status: "pending" | "approved" | "expired" | "refused";
        computerId?: string;
        name?: string;
        token?: string;
      }>(server, "/api/computers/pair/poll", {
        pollToken: started.pollToken,
      }).catch(() => undefined);
      if (result === undefined || result.status === "pending") continue;
      if (result.status === "expired") {
        log("That code expired. Starting over.");
        break;
      }
      if (result.status === "refused") {
        throw new Refused(
          "Pairing was cancelled on the page. To pair this computer, run the command again.",
        );
      }
      const config: Config = {
        server,
        computerId: result.computerId!,
        name: result.name!,
        token: result.token!,
        readOnly,
      };
      saveConfig(config);
      log(`Paired as "${config.name}"${readOnly ? " (read-only)" : ""}.`);
      return config;
    }
  }
}

/** What this machine can do, said once when it enrolls and every time it connects. */
function capabilities() {
  return {
    // A daemon runs where there is a real system under it: programs, and ports to reach.
    realPrograms: true,
    // A terminal needs a tty, which python3 or `script` gives: see node-pty.ts.
    pty: ptyBacking() !== "none",
    ports: true,
    screen: false,
    browser: false,
  };
}

/**
 * Become the machine an enrollment token was made for. No code and nobody to confirm it: the
 * app made the machine and started this daemon with the token. It works once, so what it
 * answers is kept, and a daemon started again with the same token carries on as that machine.
 */
async function enroll(
  server: string,
  token: string,
  saved: Config | undefined,
  readOnly: boolean,
): Promise<Config> {
  const enrolledWith = createHash("sha256").update(token).digest("hex");
  // Carried on only where it leads to the server given: never to another.
  if (saved?.enrolledWith === enrolledWith && sameServer(saved.server, server))
    return saved;
  const response = await fetch(`${server}/api/computers/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      home: HOME,
      capabilities: capabilities(),
      readOnly,
    }),
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    const reason = failure.error ?? `the server answered ${response.status}`;
    if (response.status >= 400 && response.status < 500)
      throw new Refused(reason);
    throw new Error(reason);
  }
  const result = (await response.json()) as {
    computerId: string;
    name: string;
    token: string;
  };
  const config: Config = {
    server,
    computerId: result.computerId,
    name: result.name,
    token: result.token,
    readOnly,
    enrolledWith,
  };
  saveConfig(config);
  log(`Enrolled as "${config.name}".`);
  return config;
}

function audit(entry: Record<string, unknown>): void {
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    appendFileSync(AUDIT_PATH, `${JSON.stringify(entry)}\n`);
  } catch {
    // The audit log must never stop the work it records.
  }
  const what =
    entry.kind === "exec"
      ? `ran (exit ${String(entry.exitCode)}, ${String(entry.ms)} ms): ${String(entry.command).slice(0, 200)}`
      : entry.kind === "refused"
        ? `refused to ${String(entry.what)}`
        : entry.kind === "job"
          ? `started: ${String(entry.command).slice(0, 200)}`
          : entry.kind === "job_stop"
            ? "stopped a command it had started"
            : `${String(entry.kind)} ${String(entry.path ?? "")}`;
  log(what);
}

/** Open a WebSocket to a port of this machine, as a program on it would. */
function dialPort(request: TunnelSocketRequest): Promise<TunnelSocket> {
  return new Promise((done, failed) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${request.port}${request.path}`,
      request.protocols,
      {
        // The server on the port is addressed as it would be from the machine itself.
        headers: {
          ...Object.fromEntries(request.headers),
          host: `localhost:${request.port}`,
        },
        maxPayload: TUNNEL_MESSAGE_CAP,
        handshakeTimeout: 30_000,
      },
    );
    let opened = false;
    let closed = false;
    const close = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      if (opened) request.onClose(code, reason);
    };
    socket.on("open", () => {
      opened = true;
      done({
        protocol: socket.protocol,
        send: (data) => socket.send(data, { binary: typeof data !== "string" }),
        close: (code, reason) => socket.close(code, reason),
      });
    });
    socket.on("message", (data, isBinary) => {
      const bytes = Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data as ArrayBuffer);
      request.onMessage(
        isBinary ? new Uint8Array(bytes) : bytes.toString("utf8"),
      );
    });
    socket.on("close", (code, reason) => close(code, reason.toString("utf8")));
    socket.on("unexpected-response", (_request, response) => {
      response.resume();
      failed(new Error(`the server answered ${response.statusCode}`));
      socket.terminate();
    });
    socket.on("error", (error) => {
      if (!opened) failed(error);
      close(1011, "The connection broke");
    });
  });
}

/** Keep one connection open for as long as the process lives. Resolves when it should exit. */
async function run(config: Config): Promise<void> {
  let socket: WebSocket | undefined;
  const io: DaemonIO = {
    ...nodeDaemonIO({ home: HOME, dir: CONFIG_DIR, audit }),
    ws: dialPort,
  };
  // Terminals do not outlive the daemon. One killed outright leaves them their closed input,
  // which ends them as well.
  process.on("exit", () => io.terminals?.closeAll());
  const core = new DaemonCore(
    io,
    (frame) => {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(frame);
      return true;
    },
    // The server says there may be a newer daemon: look now, not at the next look.
    { readOnly: config.readOnly, onUpdate: () => void checkForUpdate() },
  );
  // Told to stop, or left by the process that started it (killed outright, say), the daemon
  // ends the commands and terminals it runs before it goes: nobody would read or end them.
  // Jobs are kept by their folders and carry on.
  const leave = (code: number) => {
    core.endCommands();
    process.exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => leave(128 + (os.constants.signals[signal] ?? 0)));
  }
  // Told to stop everything, jobs included: what a host does that goes away and leaves nothing
  // of its own running here (the server's own computer, as bb box stops).
  process.on("SIGUSR2", () => {
    log("Told to stop everything here, jobs included, and exit.");
    void core.stopAll(STOP_ALL_WHY).finally(() => process.exit(0));
  });
  if (process.channel !== undefined) {
    process.on("disconnect", () => {
      log(
        "The daemon's supervisor is gone. Ending what runs here and exiting.",
      );
      leave(1);
    });
    // The channel is only for hearing that: it keeps nothing running.
    process.channel.unref();
  }

  // A daemon run from its source has no version to compare, and nothing on disk to replace.
  const updating = config.autoUpdate !== false && VERSION !== "dev";
  let checking = false;
  let passedOver = false;
  const checkForUpdate = async () => {
    if (!updating || checking) return;
    checking = true;
    try {
      const state = loadUpdateState();
      const result = await update({
        server: config.server,
        current: VERSION,
        script: realpathSync(process.argv[1]!),
        node: process.execPath,
        bad: state.bad,
      });
      if (result.outcome === "skipped" && !passedOver) {
        passedOver = true;
        log(
          `Staying on daemon ${VERSION}: the server's, ${result.version}, would not start here.`,
        );
      }
      if (result.outcome !== "installed") return;
      saveUpdateState({ ...state, installed: result.version });
      log(`Downloaded daemon ${result.version}, to replace ${result.from}.`);
      // Commands left running carry on by themselves. One the agent is waiting for would not.
      const until = Date.now() + UPDATE_IDLE_WAIT_MS;
      while (core.busy && Date.now() < until) await sleep(1_000);
      process.exit(RESTART_EXIT_CODE);
    } catch (error) {
      log(`Could not update the daemon: ${(error as Error)?.message ?? error}`);
    } finally {
      checking = false;
    }
  };
  if (updating)
    setInterval(() => void checkForUpdate(), UPDATE_EVERY_MS).unref();

  const ended = await keepConnected({
    server: config.server,
    token: config.token,
    name: config.name,
    log,
    hello: () => ({
      t: "hello",
      platform: process.platform,
      hostname: os.hostname(),
      home: HOME,
      // Where its jobs' folders are, for the app that names a job's log (Machines passes it on).
      jobsDir: path.join(CONFIG_DIR, "jobs"),
      arch: process.arch,
      capabilities: capabilities(),
      readOnly: config.readOnly,
      version: VERSION,
      jobs: true,
      jobEnds: true,
      terminals: io.terminals !== undefined,
      http: true,
      ws: true,
      images: io.prepareImage !== undefined,
      updates: updating,
    }),
    onSocket: (dialled) => {
      socket = dialled;
    },
    onOpen: () => {
      core.onOpen();
      // A deployment that changed dropped this connection, so this is when to ask.
      void checkForUpdate();
    },
    onFrame: (frame) => core.onFrame(frame),
  });
  if (ended === "revoked") {
    log(
      "This computer was removed from your account. Stopping what runs here, forgetting its credentials, and exiting.",
    );
    // Nobody can follow or stop what runs here any more: it is stopped now, jobs included.
    await core.stopAll("Stopped: this computer was removed.").catch(() => {});
    rmSync(CONFIG_PATH, { force: true });
    process.exit(0);
  }
  if (ended === "superseded") {
    log(
      "Another daemon connected as this computer. Exiting so the two do not fight.",
    );
  }
}

function installService(args: string[]): void {
  const script = path.resolve(process.argv[1]!);
  const service = serviceFile({
    platform: process.platform,
    home: HOME,
    node: process.execPath,
    script,
    args,
    logFile: LOG_PATH,
    dir: CONFIG_DIR,
    key: daemonFolderName(args[0]!),
  });
  if (service === undefined) {
    log(
      "Running as a service is supported on Linux (systemd) and macOS (launchd).",
    );
    process.exitCode = 1;
    return;
  }
  mkdirSync(path.dirname(service.path), { recursive: true });
  writeFileSync(service.path, service.content);
  for (const command of service.enable) {
    try {
      execFileSync(command[0]!, command.slice(1), { stdio: "ignore" });
    } catch {
      // `launchctl unload` fails the first time; the load after it is what matters.
    }
  }
  log(
    `Installed ${service.path}. bb box's program for ${args[0]} now starts by itself.`,
  );
}

const USAGE = `Usage: bb-box-daemon <server-url> [options]

  --read-only         Let the agent read files here but not run commands or change anything
  --name <name>       What the agent should call this computer (default: the hostname)
  --install-service   After pairing, keep the daemon running in the background
  --no-auto-update    Do not replace the daemon when the server has a newer one
  --auto-update       Do so again
  --enroll <token>    Become a machine the app already made, with the token it was started
                      with (or BB_BOX_ENROLL_TOKEN, and BB_BOX_SERVER for the address). No
                      code and no prompt; exits with an error if the token is refused
  --unpair            Forget this computer's credentials and exit
  --version

The daemon keeps itself up to date: it asks the server it is paired with for a newer daemon
when it connects and every few hours, and restarts as that one.
`;

/**
 * Run the daemon proper as a second process, and start it again when it has replaced itself.
 * This one stays as it was started, which is why it does so little.
 */
async function superviseSelf(): Promise<void> {
  const script = realpathSync(process.argv[1]!);
  let worker: ChildProcess | undefined;
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGUSR2"] as const) {
    process.on(signal, () => {
      stopping = true;
      worker?.kill(signal);
    });
  }
  process.exitCode = await supervise({
    work: () =>
      new Promise((resolve) => {
        worker = spawn(process.execPath, [script, ...process.argv.slice(2)], {
          // The channel is how the worker knows this process is gone, killed outright or not.
          stdio: ["inherit", "inherit", "inherit", "ipc"],
          env: { ...process.env, BB_BOX_DAEMON_WORKER: "1" },
        });
        worker.on("error", () => resolve(1));
        worker.on("exit", (code, signal) =>
          resolve(
            code ??
              128 + (signal === null ? 0 : (os.constants.signals[signal] ?? 0)),
          ),
        );
      }),
    stopping: () => stopping,
    restore: () => restorePrevious(script),
    onBad: () => {
      const state = loadUpdateState();
      if (state.installed !== undefined)
        saveUpdateState({ ...state, bad: state.installed });
    },
    log,
  });
}

async function main(): Promise<void> {
  const asked = parseArguments(process.argv.slice(2));
  if (asked.version) return void console.log(VERSION);
  if (asked.help) return void console.log(USAGE);
  const server =
    asked.server ??
    (process.env.BB_BOX_SERVER?.replace(/\/+$/, "") || undefined);
  const folder = daemonFolder({
    home: HOME,
    given: process.env.BB_BOX_DAEMON_DIR,
    server,
  });
  if (folder === undefined) {
    if (asked.unpair)
      return log("This computer is not paired with any bb box.");
    return void console.log(USAGE);
  }
  useFolder(folder);
  if (asked.unpair) {
    rmSync(CONFIG_PATH, { force: true });
    return log(
      "Forgot this computer's credentials. Remove it in the app to finish.",
    );
  }

  const token = asked.enroll ?? process.env.BB_BOX_ENROLL_TOKEN;
  const enrolling = token !== undefined && token !== "";
  let config = loadConfig();
  // Given a server, it connects to that one or to none: never to the one its folder was paired
  // with before. (Enrolling makes a new pairing with the server given, in place of this one.)
  if (!enrolling && config !== undefined && server !== undefined) {
    if (!sameServer(config.server, server)) {
      throw new Refused(
        `The program in ${CONFIG_DIR} is paired with ${config.server}, not ${server}. To pair this computer with ${server} as well, run it with BB_BOX_DAEMON_DIR set to a folder of its own. To pair it with ${server} instead, run it once with --unpair first.`,
      );
    }
  }

  if (process.env.BB_BOX_DAEMON_WORKER !== "1" && VERSION !== "dev")
    return superviseSelf();
  // What the agent runs here inherits the daemon's environment, and is no worker of anything.
  delete process.env.BB_BOX_DAEMON_WORKER;
  delete process.env.BB_BOX_DAEMON_STOP_ALL_WHY;

  if (enrolling) {
    if (server === undefined) {
      throw new Refused(
        "Enrolling needs the server's address: pass it, or set BB_BOX_SERVER.",
      );
    }
    // The token is this machine's alone. What the agent runs here has no use for it.
    delete process.env.BB_BOX_ENROLL_TOKEN;
    config = await enroll(server, token, config, asked.readOnly);
  } else if (config === undefined) {
    if (server === undefined) return void console.log(USAGE);
    config = await pair(server, asked.readOnly, asked.name);
  }
  if (asked.readOnly && !config.readOnly) {
    // The owner tightened access since pairing; honor it from now on.
    config = { ...config, readOnly: true };
    saveConfig(config);
  }
  if (
    asked.autoUpdate !== undefined &&
    asked.autoUpdate !== (config.autoUpdate !== false)
  ) {
    // Said once, it holds until the owner says otherwise.
    config = { ...config, autoUpdate: asked.autoUpdate };
    saveConfig(config);
    log(
      asked.autoUpdate
        ? "The daemon keeps itself up to date."
        : "The daemon no longer updates itself.",
    );
  }
  if (asked.installService) return installService([config.server]);
  // A machine its owner paired is their own: what an agent runs here should find the programs
  // a terminal of theirs finds. A service is started with a bare PATH, without a version
  // manager's directory or `~/.local/bin`. A machine the app made keeps the PATH it was
  // started with, which is whatever made it meant it to have.
  if (config.enrolledWith === undefined && process.platform !== "win32") {
    const found = await loginPath();
    if (found !== undefined)
      process.env.PATH = joinedPath(found, process.env.PATH);
    log(
      found === undefined
        ? "Could not read the PATH of your login shell. Commands run with the daemon's own."
        : "Commands run with the PATH of your login shell.",
    );
  }
  await run(config);
}

main().catch((error) => {
  log(`Stopped: ${(error as Error)?.message ?? error}`);
  process.exitCode = 1;
});
