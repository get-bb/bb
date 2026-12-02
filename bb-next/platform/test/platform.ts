/**
 * Runs the real platform (`node src/main.ts`) on a temporary data directory and a free port in
 * 20900 to 20999, and talks to it over HTTP the way the shell does: with a cookie, and an
 * `Origin` naming the platform.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

export interface Running {
  readonly url: string;
  readonly dataDir: string;
  readonly stop: () => Promise<void>;
}

export const tempDataDir = () => mkdtempSync(join(tmpdir(), "bb-next-test-"));

/** Starts the platform; tries other ports in 20900 to 20999 while the one it picked is taken. */
export async function startPlatform(dataDir = tempDataDir()): Promise<Running> {
  let lastOutput = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = 20900 + Math.floor(Math.random() * 100);
    const child = spawn(process.execPath, [main, "--port", String(port)], {
      env: { ...process.env, BB_NEXT_DATA: dataDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const started = await new Promise<boolean>((resolve) => {
      let output = "";
      const onData = (chunk: Buffer) => {
        output += chunk.toString();
        lastOutput = output;
        if (output.includes("bb next platform at")) resolve(true);
      };
      child.stdout!.on("data", onData);
      child.stderr!.on("data", onData);
      child.once("exit", () => resolve(false));
    });
    if (started) return { url: `http://127.0.0.1:${port}`, dataDir, stop: () => stop(child) };
  }
  throw new Error(`The platform did not start:\n${lastOutput}`);
}

const stop = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
  });

/** One person's browser, reduced to a cookie jar and the shell's `Origin`. */
export class Person {
  private cookies = new Map<string, string>();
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

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(this.url + path, {
      method,
      headers: {
        ...(this.origin === null ? {} : { origin: this.origin }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.cookies.size > 0
          ? { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") }
          : {}),
        ...headers,
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const [name, value] = pair!.split("=");
      if (value === "") this.cookies.delete(name!);
      else this.cookies.set(name!, value!);
    }
    const text = await response.text();
    return { status: response.status, body: text === "" ? {} : JSON.parse(text), response };
  }

  signUp(name: string, email: string, invitation?: string) {
    return this.call(
      "POST",
      "/shell/auth/sign-up/email",
      { name, email, password: "correct horse" },
      invitation === undefined ? {} : { "bb-invitation": invitation },
    );
  }

  signIn(email: string) {
    return this.call("POST", "/shell/auth/sign-in/email", { email, password: "correct horse" });
  }
}
