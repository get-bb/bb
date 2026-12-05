/**
 * Runs the real platform (`node src/main.ts`) on a temporary data directory and a free port in
 * the sixty from `portBase` (its backends take the ports just above), and talks to it the way the shell and
 * frames do. Every temporary directory is removed by `cleanUp()`.
 *
 * With `BB_BOX_PACKAGE_DIR` set (by `pnpm check:package`), the platform is the packed package
 * installed in that folder, started with its one command, `npx <name>`. Given no apps, or
 * exactly the bundled one (Do Code), it runs the package's own; any other apps folder is passed
 * as `BB_BOX_APPS`, as a person would.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer, type Server } from "node:net";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, onTestFinished } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
/** The folder the packed package was installed in, when the tests run against it. */
export const packageDir = process.env["BB_BOX_PACKAGE_DIR"] || undefined;
/** The package's name, which is also its command. */
export const packageName: string = JSON.parse(
  readFileSync(new URL("../../package/package.json", import.meta.url), "utf8"),
).name;
const bundledApps = ["do-code"].map((name) =>
  realpathSync(fileURLToPath(new URL(`../../apps/${name}`, import.meta.url))),
);
/**
 * Whether this apps folder holds only apps the package bundles (Do Code): a test of those runs
 * against the package's own apps.
 */
const isBundled = (apps: string) => {
  const held = readdirSync(apps).map((name) => realpathSync(join(apps, name)));
  return held.length > 0 && held.every((app) => bundledApps.includes(app));
};
export const fixture = (...parts: string[]) =>
  fileURLToPath(new URL(["fixtures", ...parts].join("/"), import.meta.url));
export const helloApp = fileURLToPath(
  new URL("../../apps/hello", import.meta.url),
);

/**
 * The tests use sixty ports from here (`BB_BOX_TEST_PORT`, default 20900), so two checkouts can
 * run their tests at once on different bases.
 */
export const portBase = Number(process.env["BB_BOX_TEST_PORT"] ?? 20900);
/** A platform's ports: its own, and five above it for its backends. */
const blockSize = 6;
/**
 * The block kept for a test that stops a platform and starts it again on its port, and that
 * cannot take any block (Do Code's restart test). A test that starts a platform on it holds it
 * until the test is over (`holdPort`), waiting its turn. A test that can take any block asks for
 * one to be held (`hold`), and does not wait on this one.
 */
export const restartPort = portBase + 48;

/**
 * Who holds a port, and who waits for it: a folder of tickets named for when each asked and by
 * which process. The oldest ticket of a process still running holds it; the others wait their
 * turn, so that a file with several such tests in a row cannot keep another out. A held port is
 * passed over by every start that did not ask for it, in this process or another (`pnpm check`
 * runs the packages' tests at once, and a browser suite's engines are files of their own): while
 * a held platform is down, no other test's platform comes up on its port, where its pages would
 * talk to a platform that does not know them.
 */
const queueOf = (port: number) => join(tmpdir(), `bb-box-test-port-${port}`);
/** The ports this process holds, and how to let each go. */
const held = new Map<number, () => void>();

/** The live tickets for a port, oldest first; those of processes that ended are removed. */
const ticketsFor = (port: number) => {
  let names: string[];
  try {
    names = readdirSync(queueOf(port)).sort();
  } catch {
    return [];
  }
  return names.filter((name) => {
    // A ticket left by a process that ended without letting go is nobody's.
    if (alive(Number(name.split("-")[1]))) return true;
    rmSync(join(queueOf(port), name), { force: true });
    return false;
  });
};

/** Whether a test other than this process's holds or waits for this port. */
const heldByAnother = (port: number) =>
  !held.has(port) &&
  ticketsFor(port).some((name) => name.split("-")[1] !== String(process.pid));

/**
 * Holds a port for the test running now, across processes, waiting for those that asked first;
 * false if it is still not this one's turn at `until` (or, with `wait` false, if another asked
 * first). Let go when the test is over (by `cleanUp` when not started in a test), or when the
 * process ends.
 */
const holdPort = async (port: number, until: number, wait = true) => {
  if (held.has(port)) return true;
  const queue = queueOf(port);
  mkdirSync(queue, { recursive: true });
  const ticket = `${String(Date.now()).padStart(15, "0")}-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(join(queue, ticket), "");
  const release = () => {
    if (held.get(port) === release) held.delete(port);
    process.off("exit", release);
    rmSync(join(queue, ticket), { force: true });
  };
  process.on("exit", release);
  for (;;) {
    if (ticketsFor(port)[0] === ticket) break;
    if (!wait || Date.now() >= until) {
      release();
      return false;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, 250 + Math.random() * 250),
    );
  }
  held.set(port, release);
  try {
    onTestFinished(release);
  } catch {
    // Not in a test (a `beforeAll`, or a script): `cleanUp` lets go.
  }
  return true;
};

const temporary: string[] = [];
const running: Running[] = [];
const spawned: Array<() => Promise<void>> = [];

/** How much of each platform's output a failed test was already given: its length then. */
const said = new WeakMap<Running, number>();
/** The most lines of a platform's output a failed test is given. */
const SAID_LINES = 300;
// A failed test is given what each platform still running printed since the last failed test
// was (its backends' output among it), its last lines, in the test's own output: without it a
// backend that would not start, or died, leaves nothing to tell why.
try {
  beforeEach((context) => {
    context.onTestFailed(() => {
      for (const platform of running) {
        const output = platform.output();
        const lines = output.slice(said.get(platform) ?? 0).split("\n");
        said.set(platform, output.length);
        if (lines.join("").trim() === "") continue;
        const shown = lines.slice(-SAID_LINES).join("\n");
        const left =
          lines.length > SAID_LINES ? ` (its last ${SAID_LINES} lines)` : "";
        console.error(
          `\n--- The platform at ${platform.url} printed${left}:\n${shown}\n---`,
        );
      }
    });
  });
} catch {
  // Not in a test file (a script): nothing to give.
}
export const tempDir = (label: string) => {
  const dir = mkdtempSync(join(tmpdir(), `bb-box-test-${label}-`));
  temporary.push(dir);
  return dir;
};

/** Stops every platform a test started and removes every temporary directory. */
export const cleanUp = async () => {
  const stopped = running.splice(0);
  await Promise.all(stopped.map((platform) => platform.stop()));
  await Promise.all(spawned.splice(0).map((stop) => stop()));
  for (const release of held.values()) release();
  await Promise.all([...beside.keys()].map(letBesideGo));
  for (const dir of temporary.splice(0))
    rmSync(dir, { recursive: true, force: true });
  const strayed = stopped.flatMap(strays);
  if (strayed.length > 0) throw new Error(strayed.join("\n"));
};

/**
 * The block after a platform's own, kept for it (`wide`) by listening on its first port: no
 * other platform starts there, since a start takes a block by its first port.
 */
const beside = new Map<number, Server>();
const takeBeside = (port: number) =>
  new Promise<boolean>((resolve) => {
    if (beside.has(port)) return resolve(true);
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port + blockSize, "127.0.0.1", () => {
      beside.set(port, server);
      resolve(true);
    });
  });
const letBesideGo = (port: number) =>
  new Promise<void>((resolve) => {
    const server = beside.get(port);
    beside.delete(port);
    if (server === undefined) return resolve();
    server.close(() => resolve());
  });

/** The ports of a platform's block, or of its two (`wide`), that its backends may take. */
const widePorts = new WeakSet<Running>();
const ownPort = (platform: Running, port: number) => {
  const above = port - platform.port;
  return (
    (above >= 1 && above < blockSize) ||
    (widePorts.has(platform) && above > blockSize && above < 2 * blockSize)
  );
};

/**
 * The backends of a platform that came up outside its own ports, each as a sentence. The
 * platform gives a backend the first free port above its own, so one with more backends at
 * once than its block has ports takes the next block's, where another test's platform is: that
 * platform then takes this one's backend for its own app, and it is the other test that fails.
 */
const strays = (platform: Running) =>
  [...platform.output().matchAll(/^\[(.+?)\] ready on 127\.0\.0\.1:(\d+)$/gm)]
    .filter(([, , port]) => !ownPort(platform, Number(port)))
    .map(
      ([, app, port]) =>
        `The platform at port ${platform.port} ran the backend of ${app} on port ${port}, which is outside its own ports and may be another test's: it runs more backends at once than it has ports for. Start it with \`wide: true\`, or with fewer apps.`,
    );

/** An apps directory holding these app folders (as links). */
export const appsDir = (...folders: string[]) => {
  const dir = tempDir("apps");
  for (const folder of folders)
    symlinkSync(folder, join(dir, basename(folder)));
  return dir;
};

export interface Running {
  readonly url: string;
  readonly port: number;
  readonly dataDir: string;
  readonly child: ChildProcess;
  /** The setup token printed at start, while there is no owner. */
  readonly setupToken: string | undefined;
  /** Everything the platform has printed so far. */
  readonly output: () => string;
  /** Waits until the output matches, and returns the match. */
  readonly waitFor: (
    pattern: RegExp,
    timeoutMs?: number,
  ) => Promise<RegExpMatchArray>;
  readonly stop: (signal?: NodeJS.Signals) => Promise<void>;
}

export interface StartOptions {
  /** Use the test-only entry point with short body, publish-idle and answer deadlines. */
  readonly shortDeadlines?: boolean;
  /**
   * Sign-in with GitHub, against this stand-in (test/github.ts): the test-only entry point that
   * sends the platform's requests to GitHub there, with the stand-in's OAuth app set.
   */
  readonly github?: {
    readonly url: string;
    readonly clientId: string;
    readonly clientSecret: string;
  };
  /**
   * Where MCP clients' documents are published instead of their https addresses (the test-only
   * entry point fixtures/oauth.ts): `<url>/<host><path>`.
   */
  readonly clientMetadata?: string;
  readonly dataDir?: string;
  readonly apps?: string;
  readonly env?: Record<string, string>;
  /** Start on this port (again and again, until it is free), not on one picked at random. */
  readonly port?: number;
  /**
   * Hold the block for the rest of the test (`holdPort`), for a test that stops the platform and
   * starts it again on `port`: no other test's platform starts there meanwhile.
   */
  readonly hold?: boolean;
  /**
   * Give it the block after its own too: for a platform that runs more than five backends at
   * once (Do Code, Machines and four apps a test installs, or a version tried beside the live
   * one), which would otherwise take the ports of the next block's platform.
   */
  readonly wide?: boolean;
}

/**
 * How long a start waits for a block of ports: other files' platforms hold theirs for as long as
 * their tests run, and the platform's and the apps' suites run at once on the same blocks. Every
 * test's time allowed (vitest.config.ts) counts this wait and the test's own work.
 */
export const startWaitMs = 120_000;

/** Whether nothing listens on this port of 127.0.0.1 right now. */
const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

/**
 * A port for a platform: the first of a block nobody is on, tried in random order (of `blocks`,
 * the tests' own by default), or the one asked for once it is free. Looking costs no start, so waiting for one does not load the machine.
 */
export const freeStartPort = async (
  wanted: number | undefined,
  until: number,
  // The packed package's check has thirty ports (`portBase` 20960): four blocks of six.
  blocks = Array.from(
    { length: packageDir === undefined ? 8 : 4 },
    (_, i) => portBase + blockSize * i,
  ),
  // With the block after it free as well, for a platform given two.
  wide = false,
) => {
  while (Date.now() < until) {
    const candidates =
      wanted !== undefined
        ? [wanted]
        : (wide ? blocks.slice(0, -1) : blocks).toSorted(
            () => Math.random() - 0.5,
          );
    for (const port of candidates) {
      if (
        (wanted !== undefined || !heldByAnother(port)) &&
        (await portFree(port)) &&
        (!wide ||
          beside.has(port) ||
          (!heldByAnother(port + blockSize) &&
            (await portFree(port + blockSize))))
      )
        return port;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, 250 + Math.random() * 250),
    );
  }
  return undefined;
};

/** Starts the platform; waits for a block of ports nobody is on, and tries again if one is taken. */
export async function startPlatform(
  options: StartOptions = {},
): Promise<Running> {
  const dataDir = options.dataDir ?? tempDir("data");
  // The package runs its own apps unless it is given others.
  const apps =
    packageDir !== undefined &&
    (options.apps === undefined || isBundled(options.apps))
      ? undefined
      : (options.apps ?? appsDir());
  let lastOutput = "";
  const until = Date.now() + startWaitMs;
  // A port another test holds, or the one kept for restarts, is waited for in turn.
  const wanted = options.port;
  if (options.wide && wanted === restartPort)
    throw new Error(
      "The block kept for restarts has no block after it: the tests' own listeners are there.",
    );
  if (
    wanted !== undefined &&
    (wanted === restartPort || heldByAnother(wanted)) &&
    !(await holdPort(wanted, until))
  ) {
    throw new Error(
      `Port ${wanted} was held by another test for ${startWaitMs / 1000} s.`,
    );
  }
  for (;;) {
    // Ports come in blocks of six (base, base + 6, ... base + 42): the platform takes the first and
    // its backends the ones above, so two platforms running at once do not take each other's
    // (one with more than five backends at once is given two blocks: `wide`).
    // base + 48 is kept for a platform that must come back on its own port (`restartPort`), and
    // base + 54 to base + 59 for the tests' own listeners.
    const port = await freeStartPort(wanted, until, undefined, options.wide);
    if (port === undefined) {
      throw new Error(
        `No block of ports was free for ${startWaitMs / 1000} s:\n${lastOutput}`,
      );
    }
    // The block after it, taken by another start since it was looked at: then another block.
    if (options.wide && !(await takeBeside(port))) continue;
    // Another start may have asked for the block since it was looked at: then another block.
    if (
      options.hold &&
      wanted === undefined &&
      !(await holdPort(port, until, false))
    )
      continue;
    const env: Record<string, string | undefined> = {
      ...process.env,
      BB_BOX_DATA: dataDir,
      BB_BOX_APPS: apps,
      ...(options.github === undefined
        ? {}
        : {
            BB_BOX_TEST_GITHUB: options.github.url,
            BB_BOX_GITHUB_CLIENT_ID: options.github.clientId,
            BB_BOX_GITHUB_CLIENT_SECRET: options.github.clientSecret,
          }),
      ...(options.clientMetadata === undefined
        ? {}
        : { BB_BOX_TEST_CLIENT_METADATA: options.clientMetadata }),
      ...options.env,
    };
    // npx and the shell it starts the command with do not pass a signal on: the package's
    // processes get a process group of their own, and are signalled as one, like Ctrl-C does.
    const child =
      packageDir === undefined
        ? spawn(
            process.execPath,
            [
              options.shortDeadlines
                ? fixture("deadlines.ts")
                : options.github
                  ? fixture("github.ts")
                  : options.clientMetadata
                    ? fixture("oauth.ts")
                    : main,
              "--port",
              String(port),
            ],
            {
              env,
              stdio: ["ignore", "pipe", "pipe"],
            },
          )
        : spawn("npx", [packageName, "--port", String(port)], {
            cwd: packageDir,
            env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          });
    const signal = (name: NodeJS.Signals) =>
      packageDir === undefined ? child.kill(name) : groupKill(child.pid!, name);
    const ended = () =>
      packageDir === undefined
        ? new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null)
              return resolve();
            child.once("exit", () => resolve());
          })
        : waitUntil(() => !groupKill(child.pid!, 0), 20_000);
    // Stopped by cleanUp whatever happens next, even if this start is given up on.
    const stopChild = async () => {
      const done = ended();
      signal("SIGTERM");
      await done;
    };
    spawned.push(stopChild);
    let output = "";
    const listeners = new Set<() => void>();
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      lastOutput = output;
      for (const listener of listeners) listener();
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    const waitFor = (pattern: RegExp, timeoutMs = 20_000) =>
      new Promise<RegExpMatchArray>((resolve, reject) => {
        const check = () => {
          const match = output.match(pattern);
          if (match === null) return false;
          listeners.delete(check);
          clearTimeout(timer);
          resolve(match);
          return true;
        };
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error(`Timed out waiting for ${pattern} in:\n${output}`));
        }, timeoutMs);
        if (!check()) listeners.add(check);
      });
    const started = await Promise.race([
      waitFor(/bb box platform at .*\n/).then(() => true),
      new Promise<boolean>((resolve) =>
        child.once("exit", () => resolve(false)),
      ),
    ]).catch(() => false);
    if (!started) {
      await stopChild();
      // Only a port taken since it was looked at is worth another try; any other failure is the
      // answer.
      if (!/is in use by another program|EADDRINUSE/.test(output)) break;
      // A block held for this start, taken by another meanwhile: let go, and look again.
      if (options.hold && wanted === undefined) held.get(port)?.();
      if (wanted === undefined) await letBesideGo(port);
      continue;
    }
    const platform: Running = {
      url: `http://127.0.0.1:${port}`,
      port,
      dataDir,
      child,
      setupToken: /\/setup\/(\S+) /.exec(output)?.[1],
      output: () => output,
      waitFor,
      stop: async (name = "SIGTERM") => {
        const done = ended();
        signal(name);
        await done;
      },
    };
    if (options.wide) widePorts.add(platform);
    running.push(platform);
    return platform;
  }
  throw new Error(`The platform did not start:\n${lastOutput}`);
}

/** One person's browser, reduced to a cookie jar and the shell's `Origin`. */
export class Person {
  cookies = new Map<string, string>();
  readonly url: string;
  readonly origin: string | null;
  constructor(url: string, origin: string | null = url) {
    this.url = url;
    this.origin = origin;
  }

  /** The same browser's cookie, sent from a page with another `Origin` (null: none). */
  from(origin: string | null) {
    const other = new Person(this.url, origin);
    other.cookies = this.cookies;
    return other;
  }

  /** A second browser signed in as the same person: its own cookie jar. */
  async another(email: string) {
    const other = new Person(this.url, this.origin);
    await other.signIn(email);
    return other;
  }

  /** Keeps the cookies an answer sets, and forgets those it ends, as a browser does. */
  keep(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, value] = pair!.split("=");
      if (value === "" || /Max-Age=0/i.test(line)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
  }

  cookieHeader() {
    return [...this.cookies]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await fetch(this.url + path, {
      method,
      headers: {
        ...(this.origin === null ? {} : { origin: this.origin }),
        ...(body === undefined
          ? {}
          : {
              "content-type":
                body instanceof Uint8Array
                  ? "application/gzip"
                  : "application/json",
            }),
        ...(this.cookies.size > 0 ? { cookie: this.cookieHeader() } : {}),
        ...headers,
      },
      body:
        body === undefined
          ? null
          : typeof body === "string" || body instanceof Uint8Array
            ? (body as string | Uint8Array<ArrayBuffer>)
            : JSON.stringify(body),
    });
    this.keep(response);
    const text = await response.text();
    let parsed: any = {};
    try {
      parsed = text === "" ? {} : JSON.parse(text);
    } catch {
      parsed = { text };
    }
    return { status: response.status, body: parsed, response };
  }

  signUp(
    name: string,
    email: string,
    link: { setup?: string; invitation?: string } = {},
  ) {
    return this.call(
      "POST",
      "/shell/auth/sign-up/email",
      { name, email, password: "correct horse" },
      {
        ...(link.setup === undefined ? {} : { "bb-setup": link.setup }),
        ...(link.invitation === undefined
          ? {}
          : { "bb-invitation": link.invitation }),
      },
    );
  }

  signIn(email: string, password = "correct horse") {
    return this.call("POST", "/shell/auth/sign-in/email", { email, password });
  }

  async frameToken(app: string): Promise<string> {
    const { status, body } = await this.call("POST", "/shell/token", { app });
    if (status !== 200)
      throw new Error(`No frame token for ${app}: ${JSON.stringify(body)}`);
    return body.token;
  }
}

/** A platform with an owner (Ada) and a member (Bea) who joined by a link. */
export const withTwo = async (options: StartOptions = {}) => {
  const platform = await startPlatform(options);
  const ada = new Person(platform.url);
  const signUp = await ada.signUp("Ada", "ada@example.com", {
    setup: platform.setupToken!,
  });
  if (signUp.status !== 200) throw new Error(JSON.stringify(signUp.body));
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const bea = new Person(platform.url);
  const joined = await bea.signUp("Bea", "bea@example.com", {
    invitation: invitation.token,
  });
  if (joined.status !== 200) throw new Error(JSON.stringify(joined.body));
  const workspace = (await ada.call("GET", "/shell/me")).body.workspace
    .id as string;
  return { platform, ada, bea, workspace };
};

/** A call from a frame: the frame token, and no cookie. */
export const frameCall = async (
  url: string,
  token: string | undefined,
  path: string,
  body: unknown = {},
  headers: Record<string, string> = {},
) => {
  const response = await fetch(url + path, {
    method: "POST",
    headers: {
      origin: "null",
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { text };
  }
  return { status: response.status, body: parsed, response };
};

/** Sends a signal to a whole process group; false when no process is left in it. */
export const groupKill = (group: number, signal: NodeJS.Signals | 0) => {
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
};

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export const waitUntil = async (
  check: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting.");
};

/**
 * A request sent exactly as written: the path is not normalised (fetch would resolve `..`) and
 * the Host header can be anything.
 */
export const raw = (
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
) =>
  new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: any;
  }>((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          let parsed: any;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = { text };
          }
          resolve({
            status: response.statusCode!,
            headers: response.headers,
            body: parsed,
          });
        });
      },
    );
    request.on("error", reject);
    request.end(body);
  });
