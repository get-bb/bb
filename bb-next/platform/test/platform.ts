/**
 * Runs the real platform (`node src/main.ts`) on a temporary data directory and a free port in
 * the sixty from `portBase` (its backends take the ports just above), and talks to it the way the shell and
 * frames do. Every temporary directory is removed by `cleanUp()`.
 *
 * With `BB_NEXT_PACKAGE_DIR` set (by `pnpm check:package`), the platform is the packed package
 * installed in that folder, started with its one command, `npx <name>`. Given no apps, or
 * exactly the bundled ones (Agents and its UI), it runs the package's own; any other apps folder
 * is passed as `BB_NEXT_APPS`, as a person would.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
/** The folder the packed package was installed in, when the tests run against it. */
export const packageDir = process.env["BB_NEXT_PACKAGE_DIR"] || undefined;
/** The package's name, which is also its command. */
export const packageName: string = JSON.parse(
  readFileSync(new URL("../../package/package.json", import.meta.url), "utf8"),
).name;
const bundledApps = ["agents", "agents-ui"].map((name) =>
  realpathSync(fileURLToPath(new URL(`../../apps/${name}`, import.meta.url))),
);
/** Whether this apps folder holds exactly the apps the package bundles. */
const isBundled = (apps: string) => {
  const held = readdirSync(apps).map((name) => realpathSync(join(apps, name)));
  return held.length === bundledApps.length && bundledApps.every((app) => held.includes(app));
};
export const fixture = (...parts: string[]) =>
  fileURLToPath(new URL(["fixtures", ...parts].join("/"), import.meta.url));
export const helloApp = fileURLToPath(new URL("../../apps/hello", import.meta.url));

/**
 * The tests use sixty ports from here (`BB_NEXT_TEST_PORT`, default 20900), so two checkouts can
 * run their tests at once on different bases.
 */
export const portBase = Number(process.env["BB_NEXT_TEST_PORT"] ?? 20900);
/** The block kept for the one test that stops a platform and starts it again on its port. */
export const restartPort = portBase + 48;

const temporary: string[] = [];
const running: Running[] = [];
const spawned: Array<() => Promise<void>> = [];
export const tempDir = (label: string) => {
  const dir = mkdtempSync(join(tmpdir(), `bb-next-test-${label}-`));
  temporary.push(dir);
  return dir;
};

/** Stops every platform a test started and removes every temporary directory. */
export const cleanUp = async () => {
  await Promise.all(running.splice(0).map((platform) => platform.stop()));
  await Promise.all(spawned.splice(0).map((stop) => stop()));
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
};

/** An apps directory holding these app folders (as links). */
export const appsDir = (...folders: string[]) => {
  const dir = tempDir("apps");
  for (const folder of folders) symlinkSync(folder, join(dir, basename(folder)));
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
  readonly waitFor: (pattern: RegExp, timeoutMs?: number) => Promise<RegExpMatchArray>;
  readonly stop: (signal?: NodeJS.Signals) => Promise<void>;
}

export interface StartOptions {
  readonly dataDir?: string;
  readonly apps?: string;
  readonly env?: Record<string, string>;
  /** How many taken ports to try (default 40, about 30 seconds). */
  readonly attempts?: number;
  /** Start on this port (again and again, until it is free), not on one picked at random. */
  readonly port?: number;
}

/** Starts the platform; tries other ports while the one it picked is taken. */
export async function startPlatform(options: StartOptions = {}): Promise<Running> {
  const dataDir = options.dataDir ?? tempDir("data");
  // The package runs its own apps unless it is given others.
  const apps =
    packageDir !== undefined && (options.apps === undefined || isBundled(options.apps))
      ? undefined
      : (options.apps ?? appsDir());
  let lastOutput = "";
  for (let attempt = 0; attempt < (options.attempts ?? 40); attempt++) {
    // Ports come in blocks of six (base, base + 6, ... base + 42): the platform takes the first and
    // its backends the ones above, so two platforms running at once do not take each other's.
    // base + 48 is kept for a platform that must come back on its own port (`restartPort`), and
    // base + 54 to base + 59 for the tests' own listeners.
    // The packed package's check has thirty ports (`portBase` 20960): four blocks of six.
    const blocks = packageDir === undefined ? 8 : 4;
    const port = options.port ?? portBase + 6 * Math.floor(Math.random() * blocks);
    if (options.port !== undefined && attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const env: Record<string, string | undefined> = {
      ...process.env,
      BB_NEXT_DATA: dataDir,
      BB_NEXT_APPS: apps,
      ...options.env,
    };
    // npx and the shell it starts the command with do not pass a signal on: the package's
    // processes get a process group of their own, and are signalled as one, like Ctrl-C does.
    const child =
      packageDir === undefined
        ? spawn(process.execPath, [main, "--port", String(port)], {
            env,
            stdio: ["ignore", "pipe", "pipe"],
          })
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
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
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
      waitFor(/bb next platform at .*\n/).then(() => true),
      new Promise<boolean>((resolve) => child.once("exit", () => resolve(false))),
    ]).catch(() => false);
    if (!started) {
      await stopChild();
      // Only a taken port is worth another try; any other failure is the answer. Other tests'
      // platforms hold the blocks while they run, so the next try waits a little for one to end.
      if (!/is in use by another program|EADDRINUSE/.test(output)) break;
      await new Promise((resolve) => setTimeout(resolve, 250 + Math.random() * 500));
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

  cookieHeader() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(this.url + path, {
      method,
      headers: {
        ...(this.origin === null ? {} : { origin: this.origin }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.cookies.size > 0 ? { cookie: this.cookieHeader() } : {}),
        ...headers,
      },
      body: body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, value] = pair!.split("=");
      if (value === "" || /Max-Age=0/i.test(line)) this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    const text = await response.text();
    let parsed: any = {};
    try {
      parsed = text === "" ? {} : JSON.parse(text);
    } catch {
      parsed = { text };
    }
    return { status: response.status, body: parsed, response };
  }

  signUp(name: string, email: string, link: { setup?: string; invitation?: string } = {}) {
    return this.call(
      "POST",
      "/shell/auth/sign-up/email",
      { name, email, password: "correct horse" },
      {
        ...(link.setup === undefined ? {} : { "bb-setup": link.setup }),
        ...(link.invitation === undefined ? {} : { "bb-invitation": link.invitation }),
      },
    );
  }

  signIn(email: string, password = "correct horse") {
    return this.call("POST", "/shell/auth/sign-in/email", { email, password });
  }

  async frameToken(app: string): Promise<string> {
    const { status, body } = await this.call("POST", "/shell/token", { app });
    if (status !== 200) throw new Error(`No frame token for ${app}: ${JSON.stringify(body)}`);
    return body.token;
  }
}

/** A platform with an owner (Ada) and a member (Bea) who joined by a link. */
export const withTwo = async (options: StartOptions = {}) => {
  const platform = await startPlatform(options);
  const ada = new Person(platform.url);
  const signUp = await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! });
  if (signUp.status !== 200) throw new Error(JSON.stringify(signUp.body));
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const bea = new Person(platform.url);
  const joined = await bea.signUp("Bea", "bea@example.com", { invitation: invitation.token });
  if (joined.status !== 200) throw new Error(JSON.stringify(joined.body));
  const workspace = (await ada.call("GET", "/shell/me")).body.workspace.id as string;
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

export const waitUntil = async (check: () => boolean | Promise<boolean>, timeoutMs = 15_000) => {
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
      { host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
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
          resolve({ status: response.statusCode!, headers: response.headers, body: parsed });
        });
      },
    );
    request.on("error", reject);
    request.end(body);
  });
