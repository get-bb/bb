import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import {
  createCodeMode,
  createScriptLedger,
  SCRIPT_PRESENTER,
  SCRIPT_TOOL_NAME,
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
  createScriptJobs,
  SCRIPT_JOB_TOOL_NAME,
  type ScriptJobRecord,
  type ScriptJobs,
} from "./script-jobs.js";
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
  deltas: ThreadDelta[];
}

const THREAD = "thr_1";
const OPTIONS = { model: null, permissionMode: "full" };

function startServer(directory: string, marks: string[]): Server {
  const deltas: ThreadDelta[] = [];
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
      execute: async (input, _api, context) => {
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
  const jobs = createScriptJobs({
    harness: async () => {
      if (harness === undefined) {
        throw new Error("no harness yet");
      }
      return harness.current();
    },
    stopRequested: (conversationId) => stops.requested(conversationId),
    log,
  });
  const codeMode = createCodeMode({
    hooks: nested.hooks,
    scripts: createScriptLedger(),
    jobs,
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
    },
    log,
    presenters: new Map([
      ["mark", DEFAULT_TOOL_PRESENTER],
      ["mark_once", DEFAULT_TOOL_PRESENTER],
      [SCRIPT_TOOL_NAME, SCRIPT_PRESENTER],
    ]),
    stops,
    nested,
    jobs,
    agentChange: async () => codeMode.agentChange("code-only", [tools]),
  });
  return { bridge, codeMode, harness, jobs, deltas };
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

function script(code: string): string {
  return `/tool codemode ${JSON.stringify({ code })}`;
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
      'completed: ["mark","mark_once"]',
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
    expect(closes(first)["codemode under nothing"]).toBe(
      `completed: Still running in the background as job ${job.id}.`,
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
    expect(
      server.jobs.stopRequested(stopped?.callId ?? ""),
      "its commands are told to stop",
    ).toBe(true);
    await until(
      "the kept job to end",
      async () =>
        (await server.jobs.read(harness, kept.id))?.status === "succeeded",
    );
  });
});
