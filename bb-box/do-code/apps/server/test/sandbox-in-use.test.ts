import { machines } from "@do-code/builtin-plugins/machines/contract.ts";
import { type Bb, callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { definePlugin, type ServerApi } from "@do-code/plugin";
import type { Resource } from "@do-code/protocol";
import {
  type DaytonaLinkSandboxLike,
  daytonaLink,
} from "../../../packages/sandbox/src/daytona/index.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reach, type SandboxServer, sandboxServer } from "./sandbox-server.ts";

/** The provider is told at most this often here, in place of every five minutes. */
const TELL_EVERY_MS = 3_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What Daytona was told, by the Daytona connector's own `used` against a client that keeps
 * what it is asked. The sandboxes themselves are real daemons in directories of this computer
 * (the `process` connector), so commands, background commands and looks are the real ones.
 */
const told: string[] = [];
/** One of the machines operations, called in a thread from outside any run of it. */
const inThread = new Map<string, (op: string, input?: object) => Promise<unknown>>();
const watch = definePlugin({
  manifest: { id: "in-use-under-test" },
  server(bb: ServerApi) {
    const sandboxes = bb.find(machines.connector, "process") as {
      status(id: string): Promise<string>;
      used?: (id: string) => Promise<void>;
    } | null;
    if (sandboxes !== null) {
      const daytona = daytonaLink({
        apiKey: "k",
        client: async () => ({
          get: async (id: string): Promise<DaytonaLinkSandboxLike> => ({
            id,
            state: (await sandboxes.status(id)) === "running" ? "started" : "stopped",
            autoStopInterval: 30,
            refreshActivity: async () => void told.push(id),
            process: { executeCommand: async () => ({ exitCode: 0 }) },
          }),
          create: async () => Promise.reject(new Error("not made here")),
          start: async () => {},
          stop: async () => {},
          delete: async () => {},
        }),
      });
      sandboxes.used = (id) => daytona.used(id);
    }
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    inThread.set(thread.id, (op, input = {}) =>
      bb.call((machines as never)[op], { threadId: thread.id, ...input } as never),
    );
  },
});

describe("a sandbox whose provider stops what it takes to be idle", () => {
  let at: SandboxServer;
  let bb: Bb;
  let threadId: string;
  let home: string;
  let sandbox: string;

  beforeAll(async () => {
    at = await sandboxServer({ DOCODE_SANDBOX_IN_USE_MS: String(TELL_EVERY_MS) }, [reach, watch]);
    bb = at.bb;
    threadId = (await newThread(bb)).id;
  }, 120_000);
  afterAll(() => at.close());

  const machine = async () =>
    (
      await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${threadId}`)
    ).resources.find((one) => one.kind === "machine")!;
  const minutes = (n: number) => Date.now() + n * 60_000;

  it("tells the provider when a tool call uses the machine, and not again for the next one", async () => {
    const first = await callTool(bb, threadId, "bash", { command: "echo one > a.txt" });
    expect(first.call.status).toBe("done");
    home = at.homes()[0]!;
    sandbox = (await machine()).title;
    // Told by the time the call has answered: nothing of it is left to happen afterwards.
    expect(told.length).toBe(1);
    const second = await callTool(bb, threadId, "bash", { command: "cat a.txt" });
    expect(second.call.output).toContain("one");
    expect(told.length).toBe(1);
  }, 60_000);

  it("tells nothing for a page's look or a sidebar row's, however long after", async () => {
    await sleep(TELL_EVERY_MS + 500);
    const before = told.length;
    // What a page that follows a thread asks of its machine: a look, which is no use of it.
    for (let again = 0; again < 3; again++) {
      const seen = (await inThread.get(threadId)!("exec", {
        command: "cat a.txt",
        wake: false,
      })) as { output: string };
      expect(seen.output).toContain("one");
    }
    // What keeps a sidebar row's summary of the thread fresh.
    await bb.api("sawyer", "POST", `/api/v1/resources/${threadId}/refresh`, {});
    await bb.api("sawyer", "GET", `/api/v1/resources/${threadId}`);
    await sleep(500);
    expect(told.length).toBe(before);
    // And the next use is told: the looks did not stand in for it.
    await callTool(bb, threadId, "bash", { command: "true" });
    expect(told.length).toBe(before + 1);
  }, 60_000);

  it("goes on telling the provider while a command runs in the background, every few seconds at most, and stops when it has ended", async () => {
    await sleep(TELL_EVERY_MS + 500);
    const before = told.length;
    const began = Date.now();
    const started = await callTool(bb, threadId, "bash", {
      command: "sleep 11; echo over > over.txt",
      run_in_background: true,
    });
    expect(started.call.status).toBe("done");
    // Nobody asks anything of the thread meanwhile: its own looks at the command are the use.
    await sleep(13_000);
    const during = told.length - before;
    const most = Math.ceil((Date.now() - began) / TELL_EVERY_MS) + 1;
    expect(during).toBeGreaterThanOrEqual(3);
    expect(during).toBeLessThanOrEqual(most);
    expect(new Set(told).size).toBe(1);
    expect(at.running(home)).toBe(true);
    // Over: nothing more is said for it.
    await sleep(TELL_EVERY_MS);
    const after = told.length;
    await sleep(TELL_EVERY_MS * 2);
    expect(told.length).toBe(after);
  }, 90_000);

  it("counts a command that a call waits for as use for as long as it runs: the provider goes on being told, and the idle rule stops nothing under it", async () => {
    await sleep(TELL_EVERY_MS + 500);
    const before = told.length;
    const call = callTool(bb, threadId, "bash", { command: "sleep 8; echo slept", timeout: 30 });
    await sleep(7_000);
    expect(told.length - before).toBeGreaterThanOrEqual(2);
    // Unused for sixteen minutes by the clock the sweep is given, were the command not there.
    expect(await inThread.get(threadId)!("sweep", { now: minutes(16) })).toEqual({
      stopped: [],
      deleted: [],
    });
    expect(at.running(home)).toBe(true);
    expect((await call).call.output).toContain("slept");
    // Its idle time starts where the command ended: stopped once that long has passed.
    expect(await inThread.get(threadId)!("sweep", { now: minutes(14) })).toEqual({
      stopped: [],
      deleted: [],
    });
    expect(await inThread.get(threadId)!("sweep", { now: minutes(16) })).toEqual({
      stopped: [sandbox],
      deleted: [],
    });
    expect(at.running(home)).toBe(false);
    // Stopped, it is told of no more, and a look does not start it.
    const after = told.length;
    await expect(inThread.get(threadId)!("exec", { command: "true", wake: false })).rejects.toThrow(
      /stopped/,
    );
    expect(told.length).toBe(after);
  }, 90_000);
});
