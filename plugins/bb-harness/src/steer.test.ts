import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import { createEchoModels } from "./echo-model.js";
import {
  createServerHarness,
  PI_CONTEXT,
  type ServerHarness,
} from "./harness.js";
import { createStopLedger } from "./machine-tools.js";
import { waitTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER, STEER_ENTRY_KIND } from "./translate.js";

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
  harness: ServerHarness;
  deltas: ThreadDelta[];
  logs: string[];
}

const THREAD = "thr_steered";
const OPTIONS = { model: null, permissionMode: "full" };

function startServer(directory: string): Server {
  const deltas: ThreadDelta[] = [];
  const logs: string[] = [];
  const log = (message: string, detail?: unknown): void => {
    logs.push(detail === undefined ? message : `${message}: ${String(detail)}`);
  };
  const echo = createEchoModels();
  const harness = createServerHarness({
    directory,
    extensions: [{ name: "bb.tools", tools: [waitTool.tool] }],
    resolveModels: () => echo.models,
    onReport: reportProblem(log),
    onReopenedLate: () => {},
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
    presenters: new Map([[waitTool.tool.name, DEFAULT_TOOL_PRESENTER]]),
    stops: createStopLedger(),
  });
  return { bridge, harness, deltas, logs };
}

function turnParams(text: string, clientRequestId: string) {
  return {
    threadId: THREAD,
    providerThreadId: "",
    input: [{ type: "text", text, mentions: [] }],
    clientRequestId,
    options: OPTIONS,
  } as never;
}

async function say(server: Server, text: string, id: string): Promise<void> {
  await server.bridge.turnStart(turnParams(text, id));
}

async function steer(server: Server, text: string, id: string): Promise<void> {
  await server.bridge.turnSteer?.({
    ...(turnParams(text, id) as object),
    expectedTurnId: "turn",
  } as never);
}

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

function outline(server: Server): string[] {
  const lines: string[] = [];
  for (const delta of server.deltas) {
    if (delta.kind === "input.accepted") {
      lines.push(`accepted ${delta.clientRequestId}`);
    } else if (delta.kind === "turn.open") {
      lines.push("open");
    } else if (delta.kind === "turn.boundary") {
      lines.push(`boundary ${delta.status}`);
    } else if (delta.kind === "item.open" && delta.item.type === "tool") {
      lines.push("tool opened");
    } else if (delta.kind === "item.close" && delta.item.type === "tool") {
      lines.push(`tool ${delta.status}`);
    } else if (
      delta.kind === "item.textClose" &&
      delta.channel === "agentMessage"
    ) {
      lines.push(`said ${(delta.text ?? "").split("\n").at(-1)}`);
    }
  }
  return lines;
}

function count(server: Server, kind: ThreadDelta["kind"]): number {
  return server.deltas.filter((delta) => delta.kind === kind).length;
}

function toolRunning(server: Server): boolean {
  return server.deltas.some((delta) => delta.kind === "item.progress");
}

function writing(server: Server): boolean {
  return server.deltas.some((delta) => delta.kind === "item.textDelta");
}

async function entryKinds(server: Server): Promise<string[]> {
  const conversation = await server.harness.conversationOf(THREAD);
  if (conversation === undefined) {
    return [];
  }
  const watch = await conversation.watch(PI_CONTEXT, {
    min: 1_000_000,
    max: 1_000_000,
  });
  const kinds = watch.value.entries.map((entry) => entry.kind);
  await watch.stop();
  return kinds;
}

describe("a message for a turn that is running", () => {
  let directory: string;
  let servers: Server[];

  function boot(): Server {
    const server = startServer(directory);
    servers.push(server);
    return server;
  }

  beforeEach(async () => {
    (globalThis as Record<string, unknown>).__bbHarnessTestSeam = {};
    directory = mkdtempSync(join(tmpdir(), "bb-pi-steer-"));
    servers = [];
  });

  afterEach(async () => {
    (globalThis as Record<string, unknown>).__bbHarnessTestSeam = {};
    for (const server of servers) {
      await server.bridge.dispose?.();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  async function started(): Promise<Server> {
    const server = boot();
    await server.bridge.threadStart({
      threadId: THREAD,
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    return server;
  }

  it("joins the turn after the tool round in progress, which is not cut short, and the model answers it", async () => {
    const server = await started();
    await say(server, '/tool wait {"seconds":2}', "creq_first");
    await until("the tool to run", () => toolRunning(server));
    await steer(server, "now say something else", "creq_steer");
    expect(outline(server)).not.toContain("accepted creq_steer");
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(outline(server)).toEqual([
      "accepted creq_first",
      "open",
      "said Calling wait.",
      "tool opened",
      "tool completed",
      "accepted creq_steer",
      "said echo: now say something else",
      "boundary completed",
    ]);
  });

  it("gives every message sent during one tool round to the model together, in the order sent", async () => {
    const server = await started();
    await say(server, '/tool wait {"seconds":2}', "creq_first");
    await until("the tool to run", () => toolRunning(server));
    await steer(server, "one", "creq_one");
    await steer(server, "two", "creq_two");
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(outline(server)).toEqual([
      "accepted creq_first",
      "open",
      "said Calling wait.",
      "tool opened",
      "tool completed",
      "accepted creq_one",
      "accepted creq_two",
      "said echo: two",
      "boundary completed",
    ]);
  });

  it("is answered in the same turn when it arrives while the last answer is being written", async () => {
    const server = await started();
    await say(server, "/long 60", "creq_first");
    await until("the answer to be written", () => writing(server));
    await steer(server, "one more thing", "creq_steer");
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(outline(server)).toEqual([
      "accepted creq_first",
      "open",
      "said end of the long reply",
      "accepted creq_steer",
      "said echo: one more thing",
      "boundary completed",
    ]);
  });

  it("starts a turn of its own when the turn it was meant for has just ended", async () => {
    const server = await started();
    await say(server, "hello", "creq_first");
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    await steer(server, "too late to join", "creq_late");
    await until("the next turn", () => count(server, "turn.boundary") === 2);
    expect(outline(server)).toEqual([
      "accepted creq_first",
      "open",
      "said echo: hello",
      "boundary completed",
      "accepted creq_late",
      "open",
      "said echo: too late to join",
      "boundary completed",
    ]);
  });

  it("takes a new message as a steer when a turn of the thread is still running", async () => {
    const server = await started();
    await say(server, '/tool wait {"seconds":2}', "creq_first");
    await until("the tool to run", () => toolRunning(server));
    await say(server, "sent as a new turn", "creq_second");
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(outline(server)).toEqual([
      "accepted creq_first",
      "open",
      "said Calling wait.",
      "tool opened",
      "tool completed",
      "accepted creq_second",
      "said echo: sent as a new turn",
      "boundary completed",
    ]);
  });

  it("is delivered once when the same request is sent again", async () => {
    const server = await started();
    await say(server, '/tool wait {"seconds":2}', "creq_first");
    await until("the tool to run", () => toolRunning(server));
    await steer(server, "only once", "creq_steer");
    await steer(server, "only once", "creq_steer");
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(
      outline(server).filter((line) => line === "accepted creq_steer"),
    ).toHaveLength(1);
    expect(
      (await entryKinds(server)).filter((kind) => kind === STEER_ENTRY_KIND),
    ).toHaveLength(1);
  });

  it("shows a steer the model had not read in the turn that was stopped, and gives it to the model with the next message", async () => {
    const server = await started();
    await say(server, '/tool wait {"seconds":30}', "creq_first");
    await until("the tool to run", () => toolRunning(server));
    await steer(server, "kept for later", "creq_steer");
    await server.bridge.threadStop({
      threadId: THREAD,
      providerThreadId: "",
      intent: "interrupt",
      activeTurnId: null,
    });
    expect(outline(server)).toEqual([
      "accepted creq_first",
      "open",
      "said Calling wait.",
      "tool opened",
      "tool interrupted",
      "accepted creq_steer",
      "boundary interrupted",
    ]);
    expect(await entryKinds(server)).not.toContain(STEER_ENTRY_KIND);
    await say(server, "and now this", "creq_next");
    await until("the next turn", () => count(server, "turn.boundary") === 2);
    expect(outline(server).slice(7)).toEqual([
      "accepted creq_next",
      "open",
      "said echo: and now this",
      "boundary completed",
    ]);
    const kinds = await entryKinds(server);
    expect(kinds.filter((kind) => kind === STEER_ENTRY_KIND)).toHaveLength(1);
    expect(kinds.indexOf(STEER_ENTRY_KIND)).toBeLessThan(
      kinds.lastIndexOf("pi.user"),
    );
  });

  it("survives a crash while it waits, and is delivered once in the recovered turn", async () => {
    const first = await started();
    await say(first, '/tool wait {"seconds":3}', "creq_first");
    await until("the tool to run", () => toolRunning(first));
    await steer(first, "after the crash", "creq_steer");
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    seam().crashOnClose = false;
    expect(outline(first)).not.toContain("accepted creq_steer");

    const second = boot();
    await expect(
      second.bridge.recoverThreads?.({
        threads: [
          {
            threadId: THREAD,
            providerThreadId: "",
            clientRequestId: "creq_first",
          },
        ],
      } as never),
    ).resolves.toEqual({ inFlight: [THREAD] });
    await until("the turn to end", () => count(second, "turn.boundary") === 1);
    expect(outline(second)).toEqual([
      "accepted creq_first",
      "open",
      "said Calling wait.",
      "tool opened",
      "tool completed",
      "accepted creq_steer",
      "said echo: after the crash",
      "boundary completed",
    ]);
    expect(
      (await entryKinds(second)).filter((kind) => kind === STEER_ENTRY_KIND),
    ).toHaveLength(1);
  });

  it("withdraws a waiting steer with the work bb no longer waits for after a restart, so the model never reads a message bb did not show", async () => {
    const first = await started();
    await say(first, '/tool wait {"seconds":30}', "creq_first");
    await until("the tool to run", () => toolRunning(first));
    await steer(first, "bb gave up on this", "creq_steer");
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    seam().crashOnClose = false;

    const second = boot();
    await expect(
      second.bridge.recoverThreads?.({ threads: [] }),
    ).resolves.toEqual({ inFlight: [] });
    await until("the leftover work to stop", async () => {
      const inspection = await (
        await second.harness.current()
      ).inspect(PI_CONTEXT);
      return (
        inspection.tasks.length === 0 && inspection.submissions.length === 0
      );
    });
    expect(second.logs.join("\n")).toContain(
      `thread ${THREAD} had work in the agent's storage that bb no longer waits for`,
    );
    await say(second, "a fresh start", "creq_next");
    await until("the next turn", () => count(second, "turn.boundary") === 1);
    expect(outline(second)).toEqual([
      "accepted creq_next",
      "open",
      "said echo: a fresh start",
      "boundary completed",
    ]);
    expect(await entryKinds(second)).not.toContain(STEER_ENTRY_KIND);
  }, 30_000);

  it("emits a recovered turn that was already steered from its start, with the steer once in its place", async () => {
    const first = await started();
    await say(first, '/tool wait {"seconds":2}', "creq_first");
    await until("the tool to run", () => toolRunning(first));
    await steer(first, '/tool wait {"seconds":4}', "creq_steer");
    await until("the steer to be read", () =>
      outline(first).includes("accepted creq_steer"),
    );
    await until(
      "the steered tool to run",
      () =>
        outline(first).filter((line) => line === "tool opened").length === 2,
    );
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    seam().crashOnClose = false;

    const second = boot();
    await second.bridge.recoverThreads?.({
      threads: [
        {
          threadId: THREAD,
          providerThreadId: "",
          clientRequestId: "creq_first",
        },
      ],
    } as never);
    await until("the turn to end", () => count(second, "turn.boundary") === 1);
    expect(outline(second)).toEqual([
      "accepted creq_first",
      "open",
      "said Calling wait.",
      "tool opened",
      "tool completed",
      "accepted creq_steer",
      "said Calling wait.",
      "tool opened",
      "tool completed",
      "said Waited 4 seconds.",
      "boundary completed",
    ]);
  }, 30_000);
});
