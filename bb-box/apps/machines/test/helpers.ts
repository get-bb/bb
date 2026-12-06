/**
 * Machines through a real platform (the platform's own test helpers): the prober fixture calls
 * it from a backend, for the member who calls the prober or as itself; daemons the tests start
 * by enroll token are other computers. Every computer's home is a temporary folder: the
 * platform is started with `HOME` there, which is the server's computer's home.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connect as netConnect } from "node:net";
import { WebSocket } from "ws";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { daemonFolderName } from "@bb-box/machine-link/folder";
import {
  appsDir,
  frameCall,
  type Person,
  type Running,
  tempDir,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";

export const machinesApp = fileURLToPath(new URL("..", import.meta.url));
export const proberApp = fileURLToPath(
  new URL("fixtures/prober", import.meta.url),
);
export const otherApp = fileURLToPath(
  new URL("fixtures/other", import.meta.url),
);
/** The daemon, held back while a file `held` is in its home folder (`BB_MACHINES_SERVER_DAEMON`). */
export const heldDaemon = fileURLToPath(
  new URL("fixtures/held-daemon.cjs", import.meta.url),
);
export const daemonBundle = fileURLToPath(
  new URL("../../../packages/machine-daemon/dist/daemon.cjs", import.meta.url),
);

export type Machine = {
  id: string;
  name: string;
  owner?: string;
  app?: string;
  server: boolean;
  shared: boolean;
  readOnly: boolean;
  home: string | null;
  jobsDir?: string | null;
  online: boolean;
};

/** A platform with Machines, the prober and the other app; Ada the owner, Bea a member. */
export const start = async (
  env: Record<string, string> = {},
  ...apps: string[]
) => {
  const home = tempDir("home");
  const two = await withTwo({
    apps: appsDir(machinesApp, proberApp, otherApp, ...apps),
    env: { HOME: home, ...env },
  });
  return { ...two, home: realpathSync(home) };
};

/** What an app's backend gets from Machines: `output`, or the `error` it was refused with. */
export type Answer = {
  output?: any;
  error?: { name: string; message: string };
};

/** Calls of one person, through one fixture app's backend (`prober` or `other`). */
export class Via {
  readonly platform: Running;
  readonly person: Person;
  readonly ws: string;
  readonly app: "prober" | "other";
  constructor(
    platform: Running,
    person: Person,
    ws: string,
    app: "prober" | "other" = "prober",
  ) {
    this.platform = platform;
    this.person = person;
    this.ws = ws;
    this.app = app;
  }
  private token: { value: string; at: number } | undefined;
  async frameToken() {
    if (this.token === undefined || Date.now() - this.token.at > 120_000) {
      this.token = {
        value: await this.person.frameToken(this.app),
        at: Date.now(),
      };
    }
    return this.token.value;
  }
  async prober(op: string, input: unknown) {
    const ask = async () =>
      frameCall(
        this.platform.url,
        await this.frameToken(),
        `/api/w/${this.ws}/test.bb.${this.app}/${op}`,
        input,
      );
    let { status, body } = await ask();
    // A backend that is starting (at first, or again after a test ended one) is waited for.
    for (let tries = 0; status === 502 && tries < 120; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      ({ status, body } = await ask());
    }
    if (status !== 200)
      throw new Error(`${op} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  }
  /** One Machines operation from the app's backend, for this person. */
  async call(op: string, input: unknown, asItself = false): Promise<Answer> {
    const { answer } = await this.prober("call", {
      op,
      input: JSON.stringify(input),
      asItself,
    });
    return JSON.parse(answer);
  }
  /** One that must succeed. */
  async ok(op: string, input: unknown, asItself = false): Promise<any> {
    const answer = await this.call(op, input, asItself);
    if (answer.error !== undefined)
      throw new Error(`${op}: ${JSON.stringify(answer.error)}`);
    return answer.output;
  }
  /** The page's own call to Machines, with the fixture's frame token. */
  async page(op: string, input: unknown) {
    return frameCall(
      this.platform.url,
      await this.frameToken(),
      `/api/w/${this.ws}/app.bb.machines/${op}`,
      input,
    );
  }
  /** One the page makes that must succeed, as Machines' own page does: its answer. */
  async pageOk(op: string, input: unknown): Promise<any> {
    const { status, body } = await this.page(op, input);
    if (status !== 200)
      throw new Error(`${op} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  }
}

/** Waits until Machines answers. */
export const ready = (via: Via) =>
  waitUntil(
    async () => (await via.call("list", {})).error === undefined,
    30_000,
  );

/** The machine `pick` finds in the list, once it is there and connected. */
export const online = async (
  via: Via,
  pick: (machine: Machine) => boolean,
  asItself = false,
  timeoutMs = 30_000,
): Promise<Machine> => {
  let found: Machine | undefined;
  try {
    await waitUntil(async () => {
      // Machines may be starting: its refusal is waited past.
      const { output } = await via.call("list", {}, asItself);
      const machines = (output?.machines ?? []) as Machine[];
      found = machines.find(
        (one) => pick(one) && one.online && one.home !== null,
      );
      return found !== undefined;
    }, timeoutMs);
  } catch {
    throw new Error(
      `No such computer came online:\n${via.platform.output().slice(-4000)}`,
    );
  }
  return found!;
};

const started: ChildProcess[] = [];
/** This process's environment for a daemon, without a folder of the test runner's. */
export const daemonEnv = () => {
  const { BB_BOX_DAEMON_DIR: _dir, ...env } = process.env;
  return env;
};

/**
 * A daemon on "another computer": its own home and folder, enrolled with `token`, with `more`
 * arguments. Given a `home` it is that computer's daemon started again, carrying on.
 */
export const startDaemon = (
  server: string,
  token: string,
  { more = [], home: given }: { more?: string[]; home?: string } = {},
) => {
  const home = given ?? realpathSync(tempDir("computer"));
  // Its server's own folder, as on any computer.
  const folder = join(home, ".bb-box", "daemon", daemonFolderName(server));
  const child = spawn(
    process.execPath,
    [daemonBundle, server, "--enroll", token, ...more],
    {
      env: { ...daemonEnv(), HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  started.push(child);
  return { child, home, folder, output: () => output };
};
/**
 * A daemon a person runs on a computer of theirs, from a temporary home: it asks `server` to be
 * paired, and waits. Answers once it has printed its code and the page to confirm it on.
 */
export const pairDaemon = (server: string, ...args: string[]) =>
  pairDaemonIn(realpathSync(tempDir("computer")), server, ...args);
/** The same, from a home of the test's, where something else may be already. */
export const pairDaemonIn = async (
  home: string,
  server: string,
  ...args: string[]
) => {
  const folder = join(home, ".bb-box", "daemon", daemonFolderName(server));
  const child = spawn(process.execPath, [daemonBundle, server, ...args], {
    env: { ...daemonEnv(), HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  started.push(child);
  await waitUntil(
    () => /confirm the code [A-Z0-9-]+/.test(output),
    30_000,
  ).catch(() => {
    throw new Error(`The daemon printed no code:\n${output}`);
  });
  return {
    child,
    home,
    folder,
    code: /confirm the code ([A-Z0-9-]+)/.exec(output)![1]!,
    verifyUrl: /Open (\S+)/.exec(output)![1]!,
    output: () => output,
  };
};
/**
 * What a person does on a computer of theirs: the install line, run with `sh` from `home` (the
 * script fetched from `server`, as `curl ... | sh` would), with `args` for the daemon. Answers
 * once it has printed its code, as `pairDaemon` does.
 */
export const runInstall = async (
  home: string,
  server: string,
  ...args: string[]
) => {
  const script = await (await fetch(`${server}/install.sh`)).text();
  const child = spawn("sh", ["-c", script, "sh", ...args], {
    env: { ...daemonEnv(), HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  started.push(child);
  await waitUntil(
    () => /confirm the code [A-Z0-9-]+/.test(output),
    30_000,
  ).catch(() => {
    throw new Error(`The install line printed no code:\n${output}`);
  });
  return {
    child,
    script,
    code: /confirm the code ([A-Z0-9-]+)/.exec(output)![1]!,
    output: () => output,
  };
};
/** A daemon started from `home` as `args` say, followed until it ends. */
export const runDaemon = (
  home: string,
  args: string[],
  env: Record<string, string> = {},
) => {
  const child = spawn(process.execPath, [daemonBundle, ...args], {
    env: { ...daemonEnv(), HOME: home, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on("data", (chunk: Buffer) => (output += chunk.toString()));
  started.push(child);
  const ended = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  return { child, ended, output: () => output };
};
/** Ends every daemon a test started, by the process ids it started. */
export const stopDaemons = async () => {
  await Promise.all(
    started.splice(0).map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null)
            return resolve();
          child.once("exit", () => resolve());
          child.kill("SIGTERM");
        }),
    ),
  );
};

/** The process id of Machines' backend: the process below the platform that runs its main. */
export const machinesPid = (platform: Pick<Running, "child">): number => {
  const folder = realpathSync(machinesApp);
  const childrenOf = (pid: number) =>
    readdirSync(`/proc/${pid}/task`).flatMap((task) =>
      readFileSync(`/proc/${pid}/task/${task}/children`, "utf8")
        .split(" ")
        .filter((child) => child !== "")
        .map(Number),
    );
  const below: number[] = [];
  const walk = (pid: number) => {
    for (const child of childrenOf(pid)) {
      below.push(child);
      walk(child);
    }
  };
  walk(platform.child.pid!);
  const found = below.filter((pid) => {
    try {
      return (
        realpathSync(`/proc/${pid}/cwd`) === folder &&
        readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").at(-2) ===
          "src/main.ts" &&
        !readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("supervise")
      );
    } catch {
      return false;
    }
  });
  if (found.length !== 1)
    throw new Error(`Expected one Machines process, found ${found.length}.`);
  return found[0]!;
};

/** A computer of the test's own making: one a member enrolls, its daemon's link token, no daemon. */
export const fakeComputer = async (
  via: Via,
  name: string,
  home = "/fake/home",
) => {
  const enrolled = await via.ok("enroll", { name, requestId: `fake-${name}` });
  const answer = await fetch(`${enrolled.server}/api/computers/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: enrolled.token, home }),
  });
  const { token } = (await answer.json()) as { token: string };
  return {
    id: enrolled.machine.id as string,
    server: enrolled.server as string,
    token,
    home,
  };
};

/** What a daemon says first, as the protocol has it. */
export const fakeHello = (
  home = "/fake/home",
  more: Record<string, unknown> = {},
) => ({
  t: "hello",
  platform: "linux",
  hostname: "fake",
  home,
  readOnly: false,
  version: "0.0.0-fake",
  jobs: true,
  terminals: true,
  jobEnds: true,
  ...more,
});

/** A connection as a computer's daemon, with every frame it is sent kept in `got`. */
export const connectAs = (server: string, token: string) =>
  new Promise<{
    socket: WebSocket;
    got: string[];
    closed: () => number | undefined;
  }>((resolve, reject) => {
    const socket = new WebSocket(
      `${server.replace(/^http/, "ws")}/api/computers/connect`,
      {
        headers: { authorization: `Bearer ${token}` },
      },
    );
    const got: string[] = [];
    let code: number | undefined;
    socket.on("message", (data) => got.push(data.toString()));
    socket.on("close", (closedWith) => (code = closedWith));
    socket.on("open", () => resolve({ socket, got, closed: () => code }));
    socket.on("error", reject);
  });

/**
 * A connection as a computer's daemon that never answers a close: WebSocket frames written by
 * hand over a plain socket, so it can go on talking after Machines has replaced it.
 */
export const connectRaw = async (server: string, token: string) => {
  const url = new URL(server);
  const socket = netConnect(Number(url.port), url.hostname);
  let ended = false;
  socket.on("close", () => (ended = true));
  socket.on("error", () => (ended = true));
  socket.on("data", () => {});
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  socket.write(
    `GET ${url.pathname}/api/computers/connect HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer ${token}\r\n\r\n`,
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  return {
    send: (text: string) => {
      const payload = Buffer.from(text);
      const mask = randomBytes(4);
      const head =
        payload.length < 126
          ? Buffer.from([0x81, 0x80 | payload.length])
          : Buffer.from([
              0x81,
              0x80 | 126,
              payload.length >> 8,
              payload.length & 0xff,
            ]);
      const masked = Buffer.from(
        payload.map((byte, at) => byte ^ mask[at % 4]!),
      );
      if (!ended) socket.write(Buffer.concat([head, mask, masked]));
    },
    ended: () => ended,
    destroy: () => socket.destroy(),
  };
};

/** Machines' data folder, as the platform gave it to its backend. */
export const machinesDataDir = (platform: Pick<Running, "child">) =>
  readFileSync(`/proc/${machinesPid(platform)}/environ`, "utf8")
    .split("\0")
    .find((entry) => entry.startsWith("BB_DATA_DIR="))!
    .slice("BB_DATA_DIR=".length);

/** The processes whose command line has `marker` in it (a comment at the end of a command). */
export const processesWith = (marker: string) =>
  readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(marker);
      } catch {
        return false;
      }
    })
    .map(Number);

/** Machines' store, read as it is now. */
export const machinesStore = (platform: Pick<Running, "child">) =>
  new DatabaseSync(join(machinesDataDir(platform), "machines.sqlite"), {
    readOnly: true,
  });
