import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defineTool,
  type ConversationId,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import type { ThreadDelta } from "@get-bb/plugin/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import {
  createCodeMode,
  createScriptLedger,
  SCRIPT_PRESENTER,
  SCRIPT_TOOL_NAME,
  JOB_TIMEOUT_ADVICE,
  scriptAsked,
  scriptTimeoutMs,
  workersFullText,
  YIELD_REFUSAL,
  type CodeModeParts,
} from "./code-mode.js";
import { createEchoModels } from "./echo-model.js";
import {
  createServerHarness,
  PI_CONTEXT,
  type ServerHarness,
} from "./harness.js";
import { createStopLedger } from "./machine-tools.js";
import { createNestedCalls } from "./nested-calls.js";
import {
  conflictNote,
  createScriptJobs,
  elapsedText,
  IGNORED_YIELD_NOTE,
  NOTICE_GRACE_MS,
  NOTICE_PREFIX,
  NOTICE_RESULT_CHARS,
  notStoredYetText,
  storedKeysIn,
  SCRIPT_JOB_TOOL_NAME,
  type ScriptJobRecord,
  type ScriptJobs,
  ScriptJobDoc,
} from "./script-jobs.js";
import { createJobTools, noJobText } from "./job-tools.js";
import { createScriptSpool, type ScriptSpool } from "./script-spool.js";
import { BACKGROUND_CALL_TEXT } from "./translate.js";
import { pause } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

interface Seam {
  crashOnClose?: boolean;
}

function seam(): Seam {
  const holder = globalThis as Record<string, unknown>;
  holder.__bbHarnessTestSeam ??= {};
  return holder.__bbHarnessTestSeam as Seam;
}

interface Server {
  bridge: PiBridge;
  codeMode: CodeModeParts;
  harness: ServerHarness;
  jobs: ScriptJobs;
  spool: ScriptSpool;
  deltas: ThreadDelta[];
  delivered: { key: string; text: string }[];
  leftovers: (Readonly<Record<string, unknown>> | undefined)[];
}

interface ServerOptions {
  maxWorkers?: number;
  graceMs?: number;
  wakeEveryMs?: number;
  busy?: boolean;
  held?: () => boolean;
  deliver?: "bridge" | "record";
}

const THREAD = "thr_1";
const OPTIONS = { model: null, permissionMode: "full" };

function startServer(
  directory: string,
  marks: string[],
  options: ServerOptions = {},
): Server {
  const deltas: ThreadDelta[] = [];
  const delivered: { key: string; text: string }[] = [];
  const leftovers: (Readonly<Record<string, unknown>> | undefined)[] = [];
  let bridgeOf: PiBridge | undefined;
  const log = (): void => undefined;
  const echo = createEchoModels();
  const nested = createNestedCalls();
  const stops = createStopLedger();
  const markParameters = obj({ label: str(), seconds: opt(num()) });
  const mark = (name: string, replay: "safe" | "unsafe"): ToolRegistration =>
    defineTool<typeof markParameters>({
      name,
      description: "Notes that it ran, then waits.",
      parameters: markParameters,
      replay,
      execute: async (input, api, context) => {
        await api.memo("mark.startedAt", api.now(), context);
        marks.push(input.label);
        await pause((input.seconds ?? 0) * 1000, context.abortSignal);
        return { output: [{ type: "text", text: `marked ${input.label}` }] };
      },
    }) as ToolRegistration;
  const tools = {
    name: "bb.tools",
    tools: [mark("mark", "safe"), mark("mark_once", "unsafe")],
  };
  let harness: ServerHarness | undefined;
  const spool = createScriptSpool(join(directory, "script-jobs"));
  const jobs = createScriptJobs({
    spool,
    harness: async () => {
      if (harness === undefined) {
        throw new Error("no harness yet");
      }
      return harness.current();
    },
    stopRequested: (conversationId) => stops.requested(conversationId),
    stopLeftover: (memos) => {
      leftovers.push(memos);
    },
    log,
    timing: {
      graceMs: options.graceMs ?? 40,
      wakeEveryMs: options.wakeEveryMs ?? 60_000,
      viewEveryMs: 30,
    },
    views: {
      show: async (_conversationId, view, opening) => {
        await bridgeOf?.showJob(THREAD, view, opening);
      },
    },
    notices: {
      deliver: async (_conversationId, key, text) => {
        delivered.push({ key, text });
        if (options.deliver !== "record") {
          await bridgeOf?.notice(THREAD, key, text);
        }
      },
      busy: () => options.busy ?? bridgeOf?.working(THREAD) === true,
      held: () => options.held?.() === true,
    },
  });
  const jobTools = createJobTools(jobs);
  tools.tools.push(...jobTools.map((entry) => entry.tool));
  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts: createScriptLedger(),
    jobs,
    maxWorkers: () => options.maxWorkers ?? 64,
  });
  harness = createServerHarness({
    directory,
    extensions: [tools, ...codeMode.extensions],
    resolveModels: () => echo.models,
    onReport: reportProblem(log),
    onReopenedLate: () => undefined,
    log,
  });
  const bridge = createPiBridge({
    harness,
    host: {
      emit: (_threadId, batch) => {
        deltas.push(...batch);
      },
      requestInteraction: () => Promise.reject(new Error("not asked here")),
      callTool: () => Promise.reject(new Error("not called here")),
      modelsChanged: () => {},
      readAttachment: () => Promise.reject(new Error("no attachments")),
      writeAttachment: () => Promise.reject(new Error("no attachments")),
    },
    log,
    presenters: new Map([
      ["mark", DEFAULT_TOOL_PRESENTER],
      ["mark_once", DEFAULT_TOOL_PRESENTER],
      [SCRIPT_TOOL_NAME, SCRIPT_PRESENTER],
      ...jobTools.map((entry) => [entry.tool.name, entry.presenter] as const),
    ]),
    stops,
    nested,
    jobs,
    agentChange: async () => codeMode.agentChange("code-only", [tools]),
  });
  bridgeOf = bridge;
  return {
    bridge,
    codeMode,
    harness,
    jobs,
    spool,
    deltas,
    delivered,
    leftovers,
  };
}

let requests = 0;

async function say(server: Server, text: string): Promise<string> {
  requests += 1;
  const clientRequestId = `creq_${requests}`;
  if ((await server.harness.conversationOf(THREAD)) === undefined) {
    await server.bridge.threadStart({
      threadId: THREAD,
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
  }
  await server.bridge.turnStart({
    threadId: THREAD,
    providerThreadId: "",
    input: [{ type: "text", text, mentions: [] }],
    clientRequestId,
    options: OPTIONS,
  } as never);
  return clientRequestId;
}

function script(code: string, yieldAfterMs?: number | null): string {
  return `/tool codemode ${JSON.stringify(yieldAfterMs === undefined ? { code } : { code, yield_after_ms: yieldAfterMs })}`;
}

function scriptResult(server: Server): string {
  const close = server.deltas.findLast(
    (delta) =>
      delta.kind === "item.close" &&
      delta.item.type === "tool" &&
      delta.item.tool === SCRIPT_TOOL_NAME,
  );
  return close?.kind === "item.close" ? String(close.resultText) : "";
}

async function endOf(
  server: Server,
  jobId: string,
): Promise<Readonly<ScriptJobRecord>> {
  let ended: Readonly<ScriptJobRecord> | undefined;
  await until("the job to end", async () => {
    ended = await server.jobs.read(await server.harness.current(), jobId);
    return ended !== undefined && ended.status !== "running";
  });
  return ended as Readonly<ScriptJobRecord>;
}

function jobIdIn(text: string): string {
  return /as job (j_\d+)/u.exec(text)?.[1] ?? "";
}

function closes(server: Server): Record<string, string> {
  const found: Record<string, string> = {};
  for (const delta of server.deltas) {
    if (delta.kind === "item.close" && delta.item.type === "tool") {
      found[
        `${delta.item.tool} under ${delta.key.parentRef === undefined ? "nothing" : "the script"}`
      ] =
        `${delta.status}: ${String(delta.resultText).split("Output:\n").at(-1)}`;
    }
  }
  return found;
}

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

function boundaries(server: Server): number {
  return server.deltas.filter((delta) => delta.kind === "turn.boundary").length;
}

async function jobsOf(server: Server): Promise<Readonly<ScriptJobRecord>[]> {
  const conversation = await server.harness.conversationOf(THREAD);
  if (conversation === undefined) {
    return [];
  }
  return server.jobs.listOf(await server.harness.current(), conversation.id);
}

async function onlyJob(server: Server): Promise<Readonly<ScriptJobRecord>> {
  let found: Readonly<ScriptJobRecord> | undefined;
  await until("the script's job", async () => {
    [found] = await jobsOf(server);
    return found !== undefined;
  });
  return found as Readonly<ScriptJobRecord>;
}

function textOf(result: unknown): string {
  const output = (result as { output?: { text?: string }[] } | null)?.output;
  return (output ?? []).map((block) => block.text ?? "").join("");
}

describe("a script that is a job of its thread from its first instruction", () => {
  let directory: string;
  let servers: Server[];
  let marks: string[];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-pi-script-jobs-"));
    servers = [];
    marks = [];
    seam().crashOnClose = false;
  });

  afterEach(async () => {
    seam().crashOnClose = false;
    for (const server of servers) {
      if (!server.bridge.disposed()) {
        await server.bridge.dispose?.();
      }
      await server.codeMode.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  function boot(): Server {
    const server = startServer(directory, marks);
    servers.push(server);
    return server;
  }

  async function crash(server: Server): Promise<void> {
    seam().crashOnClose = true;
    await server.bridge.dispose?.();
    await server.codeMode.close();
    seam().crashOnClose = false;
  }

  it("returns what the script returned to the call that started it, with its nested calls as rows under it, and keeps no record of it", async () => {
    const server = boot();
    await say(
      server,
      script(`return "got " + (await tools.mark({ label: "a" }));`),
    );
    await until("the turn to end", () => boundaries(server) === 1);
    expect(closes(server)).toEqual({
      "mark under the script": "completed: marked a",
      "codemode under nothing": "completed: got marked a",
    });
    expect(marks).toEqual(["a"]);
    await until(
      "the record to go",
      async () => (await jobsOf(server)).length === 0,
    );
  });

  it("does not offer the tool that runs a job's script to the model or to scripts", async () => {
    const server = boot();
    await say(
      server,
      script(`return JSON.stringify(ALL_TOOLS.map((tool) => tool.name));`),
    );
    await until("the turn to end", () => boundaries(server) === 1);
    expect(closes(server)["codemode under nothing"]).toBe(
      'completed: ["mark","mark_once","jobs_list","jobs_output","jobs_stop"]',
    );
    const conversation = await server.harness.conversationOf(THREAD);
    const agent = await conversation?.agent(PI_CONTEXT);
    expect(agent?.tools.map((tool) => tool.name)).toEqual([SCRIPT_TOOL_NAME]);
    expect(agent?.callable.map((tool) => tool.name)).toContain(
      SCRIPT_JOB_TOOL_NAME,
    );
  });

  it("after a crash while the call still waits for it, finishes in the recovered turn without running a finished call again", async () => {
    const first = boot();
    const request = await say(
      first,
      script(
        `const quick = await tools.mark({ label: "a" });\nawait tools.mark({ label: "b", seconds: 2 });\nreturn quick;`,
      ),
    );
    await until("the second call to start", () => marks.includes("b"));
    await crash(first);

    const second = boot();
    await expect(
      second.bridge.recoverThreads?.({
        threads: [
          { threadId: THREAD, providerThreadId: "", clientRequestId: request },
        ],
      } as never),
    ).resolves.toEqual({ inFlight: [THREAD] });
    await until("the turn to end", () => boundaries(second) === 1);
    expect(closes(second)["codemode under nothing"]).toBe(
      "completed: marked a",
    );
    expect(marks).toEqual(["a", "b", "b"]);
  });

  it("outlives the call and the turn that started it once handed off, and after a crash with no turn open finishes once, without running a finished call again", async () => {
    const first = boot();
    await say(
      first,
      script(
        `const quick = await tools.mark({ label: "a" });\nawait tools.mark({ label: "b", seconds: 2 });\nreturn "done after " + quick;`,
      ),
    );
    await until("the second call to start", () => marks.includes("b"));
    const job = await onlyJob(first);
    expect(job).toMatchObject({ attachment: "attached", status: "running" });
    expect(first.jobs.handOff(job.id)).toBe(true);
    await until("the turn to end", () => boundaries(first) === 1);
    expect(scriptResult(first)).toContain(
      `it goes on in the background as job ${job.id}`,
    );
    expect(closes(first)["mark under the script"]).toBe(
      `completed: ${BACKGROUND_CALL_TEXT}`,
    );
    expect((await onlyJob(first)).status).toBe("running");
    await crash(first);

    const second = boot();
    await expect(
      second.bridge.recoverThreads?.({ threads: [] } as never),
    ).resolves.toEqual({ inFlight: [] });
    let ended: Readonly<ScriptJobRecord> | undefined;
    await until("the job to end", async () => {
      ended = await second.jobs.read(await second.harness.current(), job.id);
      return ended?.status !== "running";
    });
    expect(ended).toMatchObject({
      attachment: "detached",
      status: "succeeded",
    });
    expect(textOf(ended?.result)).toContain("done after marked a");
    expect(marks).toEqual(["a", "b", "b"]);
    expect(boundaries(second)).toBe(0);
  });

  it("when stopped after a crash, stops the work its call left outside the server, which no running code may stop", async () => {
    const first = boot();
    await say(
      first,
      script(`await tools.mark({ label: "b", seconds: 30 });\nreturn "never";`),
    );
    await until("the call to start", () => marks.includes("b"));
    const job = await onlyJob(first);
    expect(first.jobs.handOff(job.id)).toBe(true);
    await until("the turn to end", () => boundaries(first) === 1);
    expect(first.leftovers).toEqual([]);
    await crash(first);

    const second = boot();
    const conversation = await second.harness.conversationOf(THREAD);
    expect(
      await second.jobs.stop(conversation?.id as ConversationId, job.id),
    ).toMatchObject({ status: "stopped" });
    expect(second.leftovers).toContainEqual(
      expect.objectContaining({ "mark.startedAt": expect.any(Number) }),
    );
  });

  it("finds the keys a script stores by name, and none it deletes or puts together", () => {
    expect(
      storedKeysIn(
        `store("a", 1); store('b', { c: 2 }); store("a", 3); store("gone", undefined); store("maybe", undefined ?? 1); store("part" + n, 1); store(name, 1); restore("x", 1); db.store("y", 1); store(\`plain\`, 1); store(\`t\${n}\`, 1);`,
      ),
    ).toEqual(["a", "b", "maybe", "plain"]);
  });

  it("tells a script that loads what a running script is still to store which script that is, and lets it load it once that ended", async () => {
    const server = boot();
    await say(
      server,
      script(
        `const made = await tools.mark({ label: "a", seconds: 6 }); store("env", made); return "made it";`,
        0,
      ),
    );
    await until("the first turn to end", () => boundaries(server) === 1);
    expect(scriptResult(server)).toContain(
      'What it stores ("env") can be loaded once it has ended, not before.',
    );
    const jobId = jobIdIn(scriptResult(server));
    await say(server, script(`return load("env").id;`, null));
    await until("the second turn to end", () => boundaries(server) === 2);
    expect(scriptResult(server)).toContain(
      notStoredYetText("env", { id: jobId, description: null }),
    );
    await say(
      server,
      script(
        `let held = false; try { load("env"); } catch { held = true; } store("env", "mine"); return JSON.stringify([held, load("other") === undefined, load("env")]);`,
        null,
      ),
    );
    await until("the third turn to end", () => boundaries(server) === 3);
    expect(scriptResult(server)).toContain('[true,true,"mine"]');
    await endOf(server, jobId);
    await say(server, script(`return "has " + load("env");`, null));
    await until("the last turn to end", () =>
      scriptResult(server).includes("has marked a"),
    );
  });

  it("answers load the same way when a script is run again after a crash, though the script that stores has ended by then", async () => {
    const first = boot();
    await say(
      first,
      script(`store("env", await tools.mark({ label: "a", seconds: 4 }));`, 0),
    );
    await until("the first turn to end", () => boundaries(first) === 1);
    const storing = jobIdIn(scriptResult(first));
    await say(
      first,
      script(
        `let said = "free"; try { load("env"); } catch { said = "held"; } await tools.mark({ label: "b", seconds: 6 }); return "was " + said;`,
        0,
      ),
    );
    await until("the second turn to end", () => boundaries(first) === 2);
    const loading = jobIdIn(scriptResult(first));
    await until("the second call to start", () => marks.includes("b"));
    await endOf(first, storing);
    await crash(first);

    const second = boot();
    await second.bridge.recoverThreads?.({ threads: [] } as never);
    expect(textOf((await endOf(second, loading)).result)).toContain("was held");
  });

  it("does not run a call again that a crash cut off and that may not be repeated: the script is told it was interrupted", async () => {
    const first = boot();
    await say(
      first,
      script(
        `try { await tools.mark_once({ label: "once", seconds: 30 }); return "finished"; } catch (error) { return "told: " + error.message; }`,
      ),
    );
    await until("the call to start", () => marks.includes("once"));
    const job = await onlyJob(first);
    first.jobs.handOff(job.id);
    await until("the turn to end", () => boundaries(first) === 1);
    await crash(first);

    const second = boot();
    await second.bridge.recoverThreads?.({ threads: [] } as never);
    let ended: Readonly<ScriptJobRecord> | undefined;
    await until("the job to end", async () => {
      ended = await second.jobs.read(await second.harness.current(), job.id);
      return ended?.status !== "running";
    });
    expect(textOf(ended?.result)).toContain(
      "told: Tool mark_once was interrupted and may have partially run",
    );
    expect(marks).toEqual(["once"]);
  });

  it("is stopped with its turn while the call waits for it, and left running by a later turn's stop once handed off", async () => {
    const server = boot();
    await say(
      server,
      script(`await tools.mark({ label: "kept", seconds: 3 }); return "kept";`),
    );
    await until("the first script to start", () => marks.includes("kept"));
    const kept = await onlyJob(server);
    server.jobs.handOff(kept.id);
    await until("the first turn to end", () => boundaries(server) === 1);

    await say(
      server,
      script(
        `await tools.mark({ label: "stopped", seconds: 30 }); return "never";`,
      ),
    );
    await until("the second script to start", () => marks.includes("stopped"));
    const stopped = (await jobsOf(server)).find((job) => job.id !== kept.id);
    await server.bridge.threadStop({
      threadId: THREAD,
      providerThreadId: "",
      intent: "interrupt",
      activeTurnId: null,
    });
    await until("the second turn to end", () => boundaries(server) === 2);
    const harness = await server.harness.current();
    await until(
      "the stopped job to end",
      async () =>
        (await server.jobs.read(harness, stopped?.id ?? ""))?.status ===
        "stopped",
    );
    const here = await server.harness.conversationOf(THREAD);
    const other = await server.harness.ensureConversation("thr_other", {
      provider: "echo",
      modelId: "echo-1",
    });
    if (!here || !stopped) throw Error("Missing script");
    expect(
      server.jobs.stopRequested(here.id, stopped.callId),
      "its commands are told to stop",
    ).toBe(true);
    expect(server.jobs.stopRequested(other.id, stopped.callId)).toBeUndefined();
    expect(await server.jobs.list(other.id)).toEqual([]);
    expect(await server.jobs.stop(other.id, kept.id)).toBeUndefined();
    expect(
      await server.jobs.output(other.id, kept.id, {
        offset: 0,
        maxBytes: 100,
        waitMs: 0,
      }),
    ).toBeUndefined();
    await until(
      "the kept job to end",
      async () =>
        (await server.jobs.read(harness, kept.id))?.status === "succeeded",
    );
  });
});

describe(
  "a script that takes longer than the call waits for it",
  { timeout: 20_000 },
  () => {
    let directory: string;
    let servers: Server[];
    let marks: string[];

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), "bb-pi-script-yield-"));
      servers = [];
      marks = [];
      seam().crashOnClose = false;
    });

    afterEach(async () => {
      seam().crashOnClose = false;
      for (const server of servers) {
        if (!server.bridge.disposed()) {
          await server.bridge.dispose?.();
        }
        await server.codeMode.close();
      }
      rmSync(directory, { recursive: true, force: true });
    });

    function boot(): Server {
      const server = startServer(directory, marks);
      servers.push(server);
      return server;
    }

    it("goes on in the background once the time is up: the call returns what it printed so far and its job, and the script ends later with its own result", async () => {
      const server = boot();
      await say(
        server,
        script(
          `text("before");\nawait tools.mark({ label: "long", seconds: 2.5 });\ntext("after");\nreturn "the end";`,
          1_000,
        ),
      );
      await until("the turn to end", () => boundaries(server) === 1);
      const result = scriptResult(server);
      expect(result).toMatch(
        /^Script still running\nWall time 1\.\d seconds\nOutput so far:\nbefore\n\nThe script was not stopped: it goes on in the background as job j_\d+\. Do not run it again\.$/u,
      );
      const ended = await endOf(server, jobIdIn(result));
      expect(ended).toMatchObject({
        attachment: "detached",
        status: "succeeded",
        handOff: { outputBytes: 7 },
      });
      expect(textOf(ended.result)).toMatch(
        /^Script completed\nWall time \d\.\d seconds\nOutput:\n==> text 1\/3 <==\nbefore\n==> text 2\/3 <==\nafter\n==> text 3\/3 <==\nthe end$/u,
      );
      expect((await server.spool.read(ended.id, 0, 1_000)).text).toBe(
        "before\nafter\n",
      );
      expect(marks).toEqual(["long"]);
    });

    it("goes to the background at once when asked to wait 0 ms, also from the first line of a script given as source only", async () => {
      const server = boot();
      await say(
        server,
        script(`await tools.mark({ label: "a", seconds: 0.5 }); return 1;`, 0),
      );
      await until("the first turn to end", () => boundaries(server) === 1);
      const first = scriptResult(server);
      expect(first).toContain("Output so far:\n(nothing yet)\n");
      expect((await endOf(server, jobIdIn(first))).status).toBe("succeeded");

      await say(
        server,
        script(
          `// @options: {"yield_after_ms": 0, "timeout_ms": 60000}\nawait tools.mark({ label: "b", seconds: 0.5 }); return 2;`,
        ),
      );
      await until("the second turn to end", () => boundaries(server) === 2);
      const second = scriptResult(server);
      expect(second).toContain("Script still running");
      expect(jobIdIn(second)).not.toBe(jobIdIn(first));
      expect(textOf((await endOf(server, jobIdIn(second))).result)).toContain(
        "Output:\n2",
      );
    });

    it("goes to the background when the script calls yieldControl(), with what it printed before, and runs on without waiting for anyone", async () => {
      const server = boot();
      await say(
        server,
        script(
          `text("checked");\nawait yieldControl();\nawait yieldControl();\nawait tools.mark({ label: "long", seconds: 1 });\nreturn "finished";`,
          600_000,
        ),
      );
      await until("the turn to end", () => boundaries(server) === 1);
      const result = scriptResult(server);
      expect(result).toContain("Output so far:\nchecked\n");
      const ended = await endOf(server, jobIdIn(result));
      expect(textOf(ended.result)).toContain("finished");
      expect((await jobsOf(server)).length).toBe(1);
    });

    it("waits for the result however long it takes when asked never to yield, and says that yieldControl() did nothing", async () => {
      const server = boot();
      await say(
        server,
        script(
          `await yieldControl();\nawait tools.mark({ label: "a", seconds: 0.4 });\nreturn "waited";`,
          null,
        ),
      );
      await until("the turn to end", () => boundaries(server) === 1);
      const result = scriptResult(server);
      expect(result).toContain("Script completed");
      expect(result).toContain(`waited${IGNORED_YIELD_NOTE}`);
    });

    it("lets go of a script that only computes, which answers no one while it runs", async () => {
      const server = boot();
      await say(
        server,
        script(
          `text("spinning");\nlet sum = 0;\nfor (let i = 0; i < 60000000; i++) sum += i % 7;\nreturn "sum " + sum;`,
          100,
        ),
      );
      await until("the turn to end", () => boundaries(server) === 1);
      const result = scriptResult(server);
      expect(result).toContain("Script still running");
      const ended = await endOf(server, jobIdIn(result));
      expect(textOf(ended.result)).toContain("spinning");
      expect(textOf(ended.result)).toContain("sum 179999994");
    });

    it("keeps each line a script printed once when the server crashes and the script is run again from its start", async () => {
      const first = boot();
      await say(
        first,
        script(
          `text("one");\nawait notify("half way");\nawait tools.mark({ label: "a" });\ntext("two");\nawait tools.mark({ label: "b", seconds: 2 });\ntext("three");\nreturn "done";`,
          0,
        ),
      );
      await until("the turn to end", () => boundaries(first) === 1);
      const jobId = jobIdIn(scriptResult(first));
      await until("the second line", async () =>
        (await first.spool.read(jobId, 0, 1_000)).text.includes("two"),
      );
      seam().crashOnClose = true;
      await first.bridge.dispose?.();
      await first.codeMode.close();
      seam().crashOnClose = false;

      const second = boot();
      await second.bridge.recoverThreads?.({ threads: [] } as never);
      const ended = await endOf(second, jobId);
      expect(ended).toMatchObject({
        status: "succeeded",
        noticeCount: 1,
        output: { events: 4, dropped: 0 },
      });
      expect(ended.notices.map((notice) => notice.text)).toEqual(["half way"]);
      expect((await second.spool.read(jobId, 0, 1_000)).text).toBe(
        "one\n[notify] half way\ntwo\nthree\n",
      );
    });

    it("refuses a time to wait that is not null or a whole number of milliseconds in range, before anything runs", async () => {
      const server = boot();
      await say(server, script(`await tools.mark({ label: "never" });`, -1));
      await until("the turn to end", () => boundaries(server) === 1);
      expect(scriptResult(server)).toContain(YIELD_REFUSAL);
      expect(marks).toEqual([]);
      expect(await jobsOf(server)).toEqual([]);
    });
  },
);

describe("what a codemode call asks for", () => {
  it("waits 30 seconds unless told otherwise, and takes the argument over the first line", () => {
    expect(scriptAsked({ code: "return 1" })).toEqual({
      code: "return 1",
      yieldAfterMs: 30_000,
    });
    expect(scriptAsked({ code: "return 1", yield_after_ms: null })).toEqual({
      code: "return 1",
      yieldAfterMs: null,
    });
    expect(
      scriptAsked({
        code: '// @options: {"yield_after_ms": null, "timeout_ms": 5000}\nreturn 1',
        yield_after_ms: 250,
      }),
    ).toEqual({
      code: '// @options: {"timeout_ms":5000}\nreturn 1',
      yieldAfterMs: 250,
    });
  });

  it("leaves a first line without the option as it is, and refuses what pi-codemode refuses", () => {
    const code = '// @options: {"timeout_ms": 5000}\nreturn 1';
    expect(scriptAsked({ code })).toEqual({ code, yieldAfterMs: 30_000 });
    expect(() =>
      scriptAsked({ code: '// @options: {"yield_after_ms": 1.5}\nreturn 1' }),
    ).toThrow(YIELD_REFUSAL);
    expect(() =>
      scriptAsked({ code: '// @options: {"nope": 1}\nreturn 1' }),
    ).toThrow("@options only supports");
    expect(() => scriptAsked({ code: "  " })).toThrow(
      "Expected JavaScript source text",
    );
  });
});

function toolResult(server: Server, tool: string): string {
  const close = server.deltas.findLast(
    (delta) =>
      delta.kind === "item.close" &&
      delta.item.type === "tool" &&
      delta.item.tool === tool,
  );
  return close?.kind === "item.close" ? String(close.resultText) : "";
}

function providerInputs(server: Server): string[] {
  return server.deltas.flatMap((delta) =>
    delta.kind === "input.provider" ? [delta.text] : [],
  );
}

type TaskDelta = Extract<
  ThreadDelta,
  { kind: "item.open" | "item.progress" | "item.close" }
>;
type TaskView = Extract<
  Extract<ThreadDelta, { kind: "item.close" }>["item"],
  { type: "backgroundTask" }
>;

function taskOf(delta: ThreadDelta): TaskView | undefined {
  const item =
    delta.kind === "item.progress"
      ? delta.snapshot
      : delta.kind === "item.close" || delta.kind === "item.open"
        ? delta.item
        : undefined;
  return item?.type === "backgroundTask" ? item : undefined;
}

function taskDeltas(server: Server): TaskDelta[] {
  return server.deltas.filter(
    (delta): delta is TaskDelta =>
      (delta.kind === "item.open" ||
        delta.kind === "item.progress" ||
        delta.kind === "item.close") &&
      taskOf(delta) !== undefined,
  );
}

function taskViews(server: Server): TaskView[] {
  return server.deltas.flatMap((delta) => taskOf(delta) ?? []);
}

function pauseTest(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe(
  "a background script and the thread it belongs to",
  { timeout: 30_000 },
  () => {
    let directory: string;
    let servers: Server[];
    let marks: string[];

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), "bb-pi-script-notice-"));
      servers = [];
      marks = [];
      seam().crashOnClose = false;
    });

    afterEach(async () => {
      seam().crashOnClose = false;
      for (const server of servers) {
        server.jobs.dispose();
        if (!server.bridge.disposed()) {
          await server.bridge.dispose?.();
        }
        await server.codeMode.close();
      }
      rmSync(directory, { recursive: true, force: true });
    });

    function boot(options?: ServerOptions): Server {
      const server = startServer(directory, marks, options);
      servers.push(server);
      return server;
    }

    async function crash(server: Server): Promise<void> {
      server.jobs.dispose();
      seam().crashOnClose = true;
      await server.bridge.dispose?.();
      await server.codeMode.close();
      seam().crashOnClose = false;
    }

    async function background(
      server: Server,
      code: string,
      yieldAfterMs = 0,
    ): Promise<string> {
      const before = boundaries(server);
      await say(server, script(code, yieldAfterMs));
      await until("the turn to end", () => boundaries(server) === before + 1);
      return jobIdIn(scriptResult(server));
    }

    it("tells an idle thread once when its script ends: a turn opens by itself with the result as its message", async () => {
      const server = boot();
      const jobId = await background(
        server,
        `await tools.mark({ label: "a", seconds: 2.5 }); return "all green";`,
      );
      await until("the notice's turn to end", () => boundaries(server) === 2);
      expect(server.delivered.map((notice) => notice.key)).toEqual([
        `${jobId}:ended`,
      ]);
      const [said] = providerInputs(server);
      expect(said).toMatch(
        new RegExp(
          `^\\[bb background script ${jobId}\\] Finished after \\ds\\.\\n\\nScript completed\\nWall time \\d\\.\\d seconds\\nOutput:\\nall green$`,
          "u",
        ),
      );
      expect(providerInputs(server)).toHaveLength(1);
      const opened = server.deltas.findLastIndex(
        (delta) => delta.kind === "turn.open",
      );
      expect(server.deltas[opened + 1]).toEqual({
        kind: "input.provider",
        text: said,
      });
      expect((await endOf(server, jobId)).completion).toBe("posted");
      await pauseTest(200);
      expect(boundaries(server)).toBe(2);
      expect(server.delivered).toHaveLength(1);
    });

    it("does not repeat in the notice what the call already showed", async () => {
      const server = boot();
      await say(
        server,
        script(
          `text("shown one"); text("shown two\\nwith a line"); notify("on it"); await tools.mark({ label: "a", seconds: 2.5 }); text("new one"); console.log("logged"); return "all green";`,
          1_000,
        ),
      );
      await until("the turn to end", () => boundaries(server) === 1);
      const shown = scriptResult(server);
      expect(shown).toContain("shown one\nshown two\nwith a line\n");
      await until("the notice", () =>
        server.delivered.some((notice) => notice.key.endsWith(":ended")),
      );
      const said = server.delivered.find((notice) =>
        notice.key.endsWith(":ended"),
      )?.text;
      expect(said).not.toContain("shown one");
      expect(said).not.toContain("with a line");
      expect(said).toContain("is not repeated. All of it: jobs_output(");
      expect(said).toMatch(
        /==> text 3\/4 <==\nnew one\n==> text 4\/4 <==\nall green\n<console_output>\nlogged\n<\/console_output>$/u,
      );
      const ended = await endOf(server, jobIdIn(shown));
      expect(textOf(ended.result)).toContain("==> text 1/4 <==\nshown one\n");
    });

    it("says in the notice when nothing came after what the call showed", async () => {
      const server = boot();
      await background(
        server,
        `text("shown"); await tools.mark({ label: "a", seconds: 2.5 });`,
        1_000,
      );
      await until("the notice", () => server.delivered.length === 1);
      expect(server.delivered[0]?.text).toMatch(/\]\n\(nothing more\)$/u);
    });

    it("still gives the error of a script that failed after its output was shown", async () => {
      const server = boot();
      await background(
        server,
        `text("shown before"); await tools.mark({ label: "a", seconds: 2.5 }); throw new Error("it broke");`,
        1_000,
      );
      await until("the notice", () => server.delivered.length === 1);
      expect(server.delivered[0]?.text).not.toContain("shown before");
      expect(server.delivered[0]?.text).toContain("Script failed\n");
      expect(server.delivered[0]?.text).toContain("Error: it broke");
    });

    it("keeps the start and the end of a long result in the notice", async () => {
      const server = boot();
      const jobId = await background(
        server,
        `await tools.mark({ label: "a", seconds: 2.5 }); text("FIRST LINE\\n" + "x".repeat(9000) + "\\nTOTAL: 3 failed");`,
      );
      await until("the notice", () => server.delivered.length === 1);
      const said = server.delivered[0]?.text ?? "";
      expect(said).toContain("FIRST LINE\n");
      expect(said).toMatch(/TOTAL: 3 failed$/u);
      expect(said).toContain(
        `characters are left out here. All of it: jobs_output({ id: "${jobId}" })]`,
      );
      expect(said.length).toBeLessThan(NOTICE_RESULT_CHARS + 400);
    });

    it("gives the notice to the turn that is running, without opening another", async () => {
      const server = boot();
      await say(
        server,
        [
          script(
            `await tools.mark({ label: "job", seconds: 0.3 }); return "from the job";`,
            0,
          ),
          script(
            `await tools.mark({ label: "waited", seconds: 1.2 }); return "from the call";`,
            null,
          ),
        ].join("\n"),
      );
      await until("the turn to end", () => boundaries(server) === 1);
      await pauseTest(300);
      expect(boundaries(server)).toBe(1);
      expect(providerInputs(server)).toHaveLength(1);
      expect(providerInputs(server)[0]).toContain("from the job");
      expect(
        server.deltas.findIndex((delta) => delta.kind === "input.provider"),
      ).toBeLessThan(
        server.deltas.findIndex((delta) => delta.kind === "turn.boundary"),
      );
      expect(
        server.deltas.filter((delta) => delta.kind === "turn.open"),
      ).toHaveLength(1);
    });

    it("sends nothing when the agent read the result first, and pages the output by offset", async () => {
      const server = boot({ graceMs: NOTICE_GRACE_MS });
      const jobId = await background(
        server,
        `text("line one"); await tools.mark({ label: "a", seconds: 2.5 }); text("line two"); return "the result";`,
      );
      await say(
        server,
        script(
          `let page; let offset = 9; do { page = await tools.jobs_output({ id: "${jobId}", offset, wait_ms: 10000 }); offset = page.next_offset; } while (page.result === null); return page.status;`,
          null,
        ),
      );
      await until("the reading turn to end", () => boundaries(server) === 2);
      const reads = server.deltas.flatMap((delta) =>
        delta.kind === "item.close" &&
        delta.item.type === "tool" &&
        delta.item.tool === "jobs_output"
          ? [String(delta.resultText)]
          : [],
      );
      expect(reads[0]).toContain("Output from byte 9 to 18 of 18:\nline two\n");
      expect(reads[0]).not.toContain("Result:");
      expect(reads.at(-1)).toContain(`${jobId}: succeeded`);
      expect(reads.at(-1)).toContain("Output from byte 18 to 18 of 18:\n");
      expect(reads.at(-1)).toMatch(
        /Result:\nScript completed[\s\S]*the result$/u,
      );
      await pauseTest(300);
      expect(server.delivered).toEqual([]);
      expect(boundaries(server)).toBe(2);
      expect((await endOf(server, jobId)).completion).toBe("collected");

      const page = await server.jobs.output(
        (await server.harness.conversationOf(THREAD))!.id,
        jobId,
        { offset: 0, maxBytes: 9, waitMs: 0 },
      );
      expect(page).toMatchObject({
        output: "line one\n",
        offset: 0,
        nextOffset: 9,
        outputBytes: 18,
        more: true,
        droppedBytes: 0,
      });
    });

    it("stops one script when asked, with the command it waited for, and sends nothing about it", async () => {
      const server = boot();
      const jobId = await background(
        server,
        `await tools.mark({ label: "long", seconds: 30 }); return "never";`,
      );
      await say(
        server,
        script(`return (await tools.jobs_list({})).jobs;`, null),
      );
      await until("the listing turn to end", () => boundaries(server) === 2);
      expect(toolResult(server, "jobs_list")).toMatch(
        new RegExp(`^${jobId}: running, \\d+s, 0 bytes of output$`, "u"),
      );
      await say(
        server,
        script(
          `return await tools.jobs_stop(${JSON.stringify({ id: jobId })});`,
          null,
        ),
      );
      await until("the stopping turn to end", () => boundaries(server) === 3);
      expect(toolResult(server, "jobs_stop")).toContain(`${jobId}: stopped`);
      expect(await endOf(server, jobId)).toMatchObject({
        status: "stopped",
        completion: "none",
      });
      await say(
        server,
        script(`return await tools.jobs_stop({ id: "j_999" });`, null),
      );
      await until("the last turn to end", () => boundaries(server) === 4);
      expect(toolResult(server, "jobs_stop")).toContain(noJobText("j_999"));
      await pauseTest(200);
      expect(server.delivered).toEqual([]);
    });

    it("wakes an idle thread for what a script says at most once in the time set, and folds the rest into the next notice", async () => {
      const server = boot({
        deliver: "record",
        busy: false,
        wakeEveryMs: 60_000,
      });
      const jobId = await background(
        server,
        `await notify("first"); await tools.mark({ label: "a", seconds: 0.4 }); await notify("second"); await notify({ third: 3 }); await tools.mark({ label: "b", seconds: 0.4 }); return "done";`,
      );
      await endOf(server, jobId);
      await until("the end to be told", () =>
        server.delivered.some((notice) => notice.key === `${jobId}:ended`),
      );
      expect(server.delivered.map((notice) => notice.key)).toEqual([
        `${jobId}:progress:1`,
        `${jobId}:ended`,
      ]);
      expect(server.delivered[0]?.text).toMatch(
        new RegExp(
          `^\\[bb background script ${jobId}\\] Still running after \\ds\\. It said \\(notify\\):\\n- first$`,
          "u",
        ),
      );
      expect(server.delivered[1]?.text).toContain(
        'Before that it said (notify):\n- second\n- {"third":3}\n\nScript completed',
      );
    });

    it("keeps what its scripts have to say while the thread is held, also over a restart, and tells it once when it no longer is", async () => {
      const first = boot({ held: () => true });
      const jobId = await background(first, `return "kept";`);
      await endOf(first, jobId);
      await pauseTest(400);
      expect(first.delivered).toEqual([]);
      await crash(first);

      let held = true;
      const second = boot({ held: () => held });
      await second.bridge.recoverThreads?.({ threads: [] } as never);
      await pauseTest(400);
      expect(second.delivered).toEqual([]);

      held = false;
      const conversation = (await second.harness.conversationOf(THREAD))!;
      second.jobs.tellHeld(conversation.id);
      second.jobs.tellHeld(conversation.id);
      await until("the notice's turn to end", () => boundaries(second) === 1);
      await pauseTest(400);
      expect(second.delivered.map((notice) => notice.key)).toEqual([
        `${jobId}:ended`,
      ]);
      expect(providerInputs(second)[0]).toContain("kept");
    });

    it("passes on what a script says at once while a turn is running", async () => {
      const server = boot({ deliver: "record", busy: true });
      const jobId = await background(
        server,
        `await notify("one"); await tools.mark({ label: "a", seconds: 0.4 }); await notify("two"); await tools.mark({ label: "b", seconds: 0.4 }); return "done";`,
      );
      await endOf(server, jobId);
      await until("the end to be told", () => server.delivered.length === 3);
      expect(server.delivered.map((notice) => notice.key)).toEqual([
        `${jobId}:progress:1`,
        `${jobId}:progress:2`,
        `${jobId}:ended`,
      ]);
    });

    it("after a restart in the middle of a script: the script finishes, no finished call runs again, and the thread is told once", async () => {
      const first = boot();
      const jobId = await background(
        first,
        `await tools.mark_once({ label: "done before" }); text("half"); await tools.mark({ label: "cut", seconds: 1.5 }); return "survived";`,
      );
      await until("the second call to start", () => marks.includes("cut"));
      await crash(first);

      const second = boot();
      await second.bridge.recoverThreads?.({ threads: [] } as never);
      expect((await endOf(second, jobId)).status).toBe("succeeded");
      await until("the notice's turn to end", () => boundaries(second) === 1);
      expect(marks).toEqual(["done before", "cut", "cut"]);
      expect(second.delivered.map((notice) => notice.key)).toEqual([
        `${jobId}:ended`,
      ]);
      expect(providerInputs(second)).toHaveLength(1);
      expect(providerInputs(second)[0]).toContain("survived");
      await crash(second);

      const third = boot();
      await third.bridge.recoverThreads?.({ threads: [] } as never);
      await pauseTest(400);
      expect(third.delivered).toEqual([]);
      expect(providerInputs(third)).toEqual([]);
      expect(boundaries(third)).toBe(0);
    });

    it("tells the thread once when the server stops between handing the notice over and noting that it did", async () => {
      const first = boot({ deliver: "record" });
      const jobId = await background(first, `return "quick";`);
      await until("the notice", () => first.delivered.length === 1);
      const conversation = (await first.harness.conversationOf(THREAD))!;
      await first.bridge.notice(THREAD, `${jobId}:ended`, "told");
      await until("the notice's turn to end", () => boundaries(first) === 2);
      await first.bridge.notice(THREAD, `${jobId}:ended`, "told");
      await pauseTest(200);
      expect(providerInputs(first)).toEqual(["told"]);
      expect(boundaries(first)).toBe(2);
      expect(conversation.id).toBeGreaterThan(0);
    });

    it("ends a script at its time limit as timed out, and says how to ask for more", async () => {
      const server = boot({ deliver: "record" });
      const jobId = await background(
        server,
        `// @options: {"timeout_ms": 300}\nawait tools.mark({ label: "slow", seconds: 20 }); return "never";`,
      );
      const ended = await endOf(server, jobId);
      expect(ended.status).toBe("timed_out");
      expect(textOf(ended.result)).toContain(JOB_TIMEOUT_ADVICE);
      await until("the notice", () => server.delivered.length === 1);
      expect(server.delivered[0]?.text).toContain("] Timed out after 0s.");
    });

    it("keeps what two scripts stored, and says so in the result of the one that replaced a key the other also changed", async () => {
      const server = boot({ deliver: "record" });
      const jobId = await background(
        server,
        `store("shared", "job"); store("only_job", 1); await tools.mark({ label: "a", seconds: 3 }); return "job done";`,
      );
      await say(
        server,
        script(
          `store("shared", "call"); store("only_call", 2); return "call done";`,
          null,
        ),
      );
      await until("the second turn to end", () => boundaries(server) === 2);
      expect(scriptResult(server)).not.toContain("also changed");
      const ended = await endOf(server, jobId);
      expect(ended.conflicts).toEqual(["shared"]);
      expect(textOf(ended.result)).toContain(
        `job done${conflictNote(["shared"])}`,
      );
      await say(
        server,
        script(
          `return [load("shared"), load("only_job"), load("only_call")];`,
          null,
        ),
      );
      await until("the third turn to end", () => boundaries(server) === 3);
      expect(scriptResult(server)).toContain('["job",1,2]');
    });

    it("refuses a script past the number the server runs at once, and says what to do", async () => {
      const server = boot({ deliver: "record", maxWorkers: 1 });
      const jobId = await background(
        server,
        `await tools.mark({ label: "holds the worker", seconds: 3 }); return 1;`,
      );
      await say(server, script(`return "second";`, null));
      await until("the second turn to end", () => boundaries(server) === 2);
      expect(scriptResult(server)).toContain(workersFullText(1));
      expect(server.codeMode.workers()).toMatchObject({ cap: 1, most: 1 });
      await endOf(server, jobId);
      await until(
        "the worker to exit",
        () => server.codeMode.workers().running === 0,
      );
      await say(server, script(`return "third";`, null));
      await until("the third turn to end", () => boundaries(server) === 3);
      expect(scriptResult(server)).toContain("third");
    });

    it("shows a person the script as a background task under the call that started it: what it waits for, what it said and printed, then how it ended", async () => {
      const server = boot({ deliver: "record" });
      const jobId = await background(
        server,
        `// Run the suite\ntext("compiling"); notify("half way"); await tools.mark({ label: "suite", seconds: 1 }); return "all green";`,
      );
      await until("the call to be shown", () =>
        taskViews(server).some(
          (task) => task.script?.currentCall !== undefined,
        ),
      );
      const call = server.deltas.find(
        (delta): delta is Extract<ThreadDelta, { kind: "item.open" }> =>
          delta.kind === "item.open" &&
          delta.item.type === "tool" &&
          delta.item.tool === SCRIPT_TOOL_NAME,
      );
      const running = taskDeltas(server).at(-1);
      expect(running).toMatchObject({
        kind: "item.progress",
        key: {
          providerItemId: `job:${jobId}`,
          parentRef: call?.key.providerItemId,
        },
        flush: true,
        snapshot: {
          type: "backgroundTask",
          familyId: jobId,
          taskType: "local_script",
          description: "Run the suite",
          status: "pending",
          taskStatus: "running",
          skipTranscript: false,
          stoppable: true,
          script: {
            jobId,
            currentCall: 'mark {"label":"suite","seconds":1}',
            lastNotice: "half way",
            outputTail: "compiling\n[notify] half way\n",
            outputBytes: 28,
          },
        },
      });
      await endOf(server, jobId);
      await until("the end to be shown", () =>
        taskDeltas(server).some((delta) => delta.kind === "item.close"),
      );
      const shown = taskDeltas(server);
      expect(shown.at(-1)).toMatchObject({
        kind: "item.close",
        key: { providerItemId: `job:${jobId}` },
        status: "completed",
        item: {
          taskStatus: "completed",
          status: "completed",
          script: { jobId, lastNotice: "half way" },
        },
      });
      const ended = taskViews(server).at(-1);
      expect(ended?.stoppable).toBeUndefined();
      expect(ended?.script?.currentCall).toBeUndefined();
      expect(ended?.script?.result).toMatch(
        /^Script completed\n[^]*all green$/u,
      );
      await pauseTest(200);
      expect(taskDeltas(server)).toHaveLength(shown.length);
      expect(shown.filter((delta) => delta.kind === "item.close")).toHaveLength(
        1,
      );
    });

    it("says nothing new of a script that did nothing new, however long it runs", async () => {
      const server = boot({ deliver: "record" });
      await background(
        server,
        `await tools.mark({ label: "quiet", seconds: 30 }); return "never";`,
      );
      await until("the call to be shown", () =>
        taskViews(server).some(
          (task) => task.script?.currentCall !== undefined,
        ),
      );
      const before = taskDeltas(server).length;
      await pauseTest(300);
      expect(taskDeltas(server)).toHaveLength(before);
      expect(before).toBeLessThanOrEqual(2);
    });

    it("stops one script for the person who asks from outside a turn, shows it as stopped, and says when there was nothing to stop", async () => {
      const server = boot({ deliver: "record" });
      const jobId = await background(
        server,
        `await tools.mark({ label: "long", seconds: 30 }); return "never";`,
      );
      const stop = server.bridge.backgroundScriptStop;
      expect(await stop?.({ threadId: THREAD, jobId })).toEqual({
        stopped: true,
      });
      expect(taskDeltas(server).at(-1)).toMatchObject({
        kind: "item.close",
        status: "interrupted",
        item: { taskStatus: "stopped", status: "interrupted" },
      });
      expect((await endOf(server, jobId)).status).toBe("stopped");
      expect(await stop?.({ threadId: THREAD, jobId })).toEqual({
        stopped: false,
      });
      expect(await stop?.({ threadId: THREAD, jobId: "j_999" })).toEqual({
        stopped: false,
      });
      expect(await stop?.({ threadId: "thr_other", jobId })).toEqual({
        stopped: false,
      });
      await pauseTest(200);
      expect(server.delivered).toEqual([]);
      expect(boundaries(server)).toBe(1);
    });

    it("shows a failed script as failed, with what it threw", async () => {
      const server = boot({ deliver: "record" });
      const failed = await background(
        server,
        `throw new Error("no such branch");`,
      );
      await endOf(server, failed);
      await until("the failure to be shown", () =>
        taskDeltas(server).some((delta) => delta.kind === "item.close"),
      );
      const view = taskViews(server).at(-1);
      expect(view).toMatchObject({ taskStatus: "failed", status: "failed" });
      expect(view?.error).toBe("Error: no such branch");
    });

    it("after a restart shows the script that is still running again, under the same task and waiting for the same call, and its end once; a later restart shows nothing", async () => {
      const first = boot({ deliver: "record" });
      const jobId = await background(
        first,
        `await tools.mark_once({ label: "done before" }); await tools.mark({ label: "cut", seconds: 1.5 }); return "survived";`,
      );
      await until("the second call to start", () => marks.includes("cut"));
      await until(
        "the job to be shown waiting for its second call",
        () =>
          taskViews(first).at(-1)?.script?.currentCall?.includes('"cut"') ===
          true,
      );
      await pauseTest(150);
      await crash(first);

      const second = boot({ deliver: "record" });
      await second.bridge.recoverThreads?.({ threads: [] } as never);
      await until("the job to be shown again", () =>
        taskDeltas(second).some((delta) => delta.kind === "item.progress"),
      );
      expect(taskDeltas(first)[0]).toMatchObject({
        kind: "item.open",
        attach: "currentOrLast",
        item: { taskStatus: "running", stoppable: true },
      });
      expect(taskDeltas(second)[0]).toMatchObject({
        kind: "item.progress",
        key: taskDeltas(first)[0]?.key,
        snapshot: { taskStatus: "running", stoppable: true },
      });
      expect(taskViews(second)[0]?.script?.currentCall).toContain('"cut"');
      expect((await endOf(second, jobId)).status).toBe("succeeded");
      await until("the end to be shown", () =>
        taskDeltas(second).some((delta) => delta.kind === "item.close"),
      );
      expect(taskViews(second).at(-1)).toMatchObject({
        taskStatus: "completed",
      });
      expect(taskViews(second).at(-1)?.script?.result).toContain("survived");
      await crash(second);

      const third = boot({ deliver: "record" });
      await third.bridge.recoverThreads?.({ threads: [] } as never);
      await pauseTest(300);
      expect(taskDeltas(third)).toEqual([]);
    });

    it("closes the task of a script whose end went unshown when the server stopped", async () => {
      const first = boot({ deliver: "record" });
      const jobId = await background(first, `return "quick";`);
      await endOf(first, jobId);
      await until("the end to be shown", () =>
        taskDeltas(first).some((delta) => delta.kind === "item.close"),
      );
      const harness = await first.harness.current();
      await harness.commit(async (tx) => {
        (
          await tx.doc(ScriptJobDoc, jobId, {
            id: jobId,
            conversationId: 0,
            callId: "",
            callerTaskId: 0,
            taskId: 0,
            description: null,
            startedAt: 0,
          })
        ).view = "open";
      }, PI_CONTEXT);
      await crash(first);

      const second = boot({ deliver: "record" });
      await second.bridge.recoverThreads?.({ threads: [] } as never);
      await until("the end to be shown again", () =>
        taskDeltas(second).some((delta) => delta.kind === "item.close"),
      );
      expect(taskViews(second).at(-1)).toMatchObject({
        taskStatus: "completed",
      });
      expect((await endOf(second, jobId)).view).toBe("closed");
    });

    it("stops the scripts of a thread that is deleted", async () => {
      const server = boot({ deliver: "record" });
      const jobId = await background(
        server,
        `text("temporary"); await tools.mark({ label: "long", seconds: 30 }); return "never";`,
      );
      await until(
        "the script to print",
        async () => (await server.spool.read(jobId, 0, 100)).size > 0,
      );
      const harness = await server.harness.current();
      const conversation = await server.harness.conversationOf(THREAD);
      if (!conversation) throw new Error("Missing conversation");
      await server.bridge.threadDeleted(THREAD);
      await until("the job to stop", async () => {
        const job = await server.jobs.read(harness, jobId);
        return job?.status === "stopped";
      });
      await server.jobs.removeConversation(harness, conversation.id);
      expect(await server.jobs.read(harness, jobId)).toBeUndefined();
      expect((await server.spool.read(jobId, 0, 100)).size).toBe(0);
      expect(server.delivered).toEqual([]);
    });
  },
);

describe("how long a script may run", () => {
  it("is 15 minutes for a call that waits and an hour in the background, 1 and 4 hours at most, counted from its start", () => {
    const minute = 60_000;
    expect(scriptTimeoutMs(0, undefined, 0)).toBe(15 * minute);
    expect(scriptTimeoutMs(0, 500 * minute, 0)).toBe(60 * minute);
    expect(scriptTimeoutMs(0, undefined, 0, "job")).toBe(60 * minute);
    expect(scriptTimeoutMs(0, 500 * minute, 0, "job")).toBe(240 * minute);
    expect(scriptTimeoutMs(0, 120 * minute, 0, "job")).toBe(120 * minute);
    expect(scriptTimeoutMs(0, undefined, 59 * minute, "job")).toBe(minute);
    expect(scriptTimeoutMs(0, undefined, 61 * minute, "job")).toBe(1);
  });

  it("is said in seconds, minutes or hours", () => {
    expect(elapsedText(4_400)).toBe("4s");
    expect(elapsedText(125_000)).toBe("2m 5s");
    expect(elapsedText(3_900_000)).toBe("1h 5m");
    expect(NOTICE_PREFIX).toBe("[bb background script");
  });
});
