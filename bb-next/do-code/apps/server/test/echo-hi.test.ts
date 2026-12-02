// Do Code's own Node server, started as a person starts it, from an empty data folder and with
// the echo model: someone signs up, starts a thread, and has the agent run `echo hi` in the
// thread's built-in shell. What the thread's state says afterwards is read back over HTTP, as the
// page reads it. This is the proof that the backend carried into bb next still runs whole.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** One of the ports this checkout's tests may use (20390 to 20399 on the machine it was built on). */
const PORT = Number(process.env.DOCODE_SERVER_TEST_PORT ?? 20390);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ENTRY = fileURLToPath(new URL("../src/node.ts", import.meta.url));

let server: ChildProcess | undefined;
let dataDir = "";
let output = "";
let cookie = "";

/** A request as the signed-in person's page makes it: same origin, with their cookie. */
async function request(method: string, path: string, body?: unknown) {
  const response = await fetch(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const set = response.headers.getSetCookie();
  if (set.length > 0) cookie = set.map((one) => one.split(";")[0]).join("; ");
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
}

const op = (name: string, input: Record<string, unknown>) =>
  request("POST", `/api/v1/ops/${name}`, input);

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const found = await read().catch(() => undefined);
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${what} did not happen within 20 s. The server said:\n${output}`);
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "do-code-echo-hi-"));
  server = spawn(
    process.execPath,
    ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", ENTRY],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        PORT: String(PORT),
        HOST: "127.0.0.1",
        DOCODE_DATA_DIR: dataDir,
        // No web app: only the API is served.
        DOCODE_WEB_DIR: join(dataDir, "no-web-app"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  server.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  await until(async () => {
    const health = await fetch(`${ORIGIN}/api/health`);
    return health.ok ? true : undefined;
  }, "The server answering /api/health");
}, 30_000);

afterAll(async () => {
  const running = server;
  if (running !== undefined && running.exitCode === null) {
    const exited = new Promise((resolve) => running.once("exit", resolve));
    running.kill("SIGTERM");
    await exited;
  }
  rmSync(dataDir, { recursive: true, force: true });
}, 60_000);

describe("Do Code's own server, from an empty data folder", () => {
  it("signs someone up, runs `echo hi` in a thread's built-in shell, and says `hi` in the thread", async () => {
    const signedUp = await request("POST", "/api/account/sign-up/email", {
      name: "Ada",
      email: "ada@example.com",
      password: "a long password",
    });
    expect(signedUp.status).toBe(200);
    const session = await request("GET", "/api/v1/session");
    expect(session.body).toMatchObject({ user: { email: "ada@example.com" } });

    const created = await op("threads.create", { id: "thr_echo_hi", requestId: "create-echo-hi" });
    expect(created.status).toBe(201);
    const sent = await op("threads.send", {
      threadId: "thr_echo_hi",
      text: '/tool bash {"command":"echo hi"}',
      requestId: "send-echo-hi",
    });
    expect(sent.status).toBe(202);

    const state = await until(async () => {
      const read = await op("threads.state", { threadId: "thr_echo_hi" });
      const found = read.body as ThreadState;
      const tool = found.messages
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool" && part.status === "done");
      return !found.busy && tool !== undefined ? found : undefined;
    }, "The thread running `echo hi` and coming to rest");
    const tool = state.messages
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool");
    expect(tool).toMatchObject({ type: "tool", name: "bash", status: "done" });
    expect(JSON.stringify(tool)).toContain("hi");
    expect(String((tool as { output?: unknown }).output).trim()).toBe("hi");
  }, 60_000);
});
