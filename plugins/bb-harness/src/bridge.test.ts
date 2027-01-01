import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ThreadDelta } from "@get-bb/plugin/provider-bridge";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import { createEchoModels } from "./echo-model.js";
import {
  createServerHarness,
  PI_CONTEXT,
  STORAGE_FILE_NAME,
  type EchoSeam,
  type ServerHarness,
} from "./harness.js";
import { progressTool } from "./agent-progress.js";
import { createStopLedger, type StopLedger } from "./machine-tools.js";
import { waitTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

interface Seam {
  crashOnClose?: boolean;
  echo?: EchoSeam;
  opening?: () => void;
  opened?: (harness: { fail(error: unknown): void }) => void;
}

function seam(): Seam {
  const holder = globalThis as Record<string, unknown>;
  holder.__bbHarnessTestSeam ??= {};
  return holder.__bbHarnessTestSeam as Seam;
}

interface Server {
  bridge: PiBridge;
  harness: ServerHarness;
  deltas: Map<string, ThreadDelta[]>;
  logs: string[];
  leftovers: (Readonly<Record<string, unknown>> | undefined)[];
  stops: StopLedger;
}

function startServer(directory: string, quietResponse?: string): Server {
  const deltas = new Map<string, ThreadDelta[]>();
  const logs: string[] = [];
  const leftovers: (Readonly<Record<string, unknown>> | undefined)[] = [];
  const stops = createStopLedger();
  const log = (message: string, detail?: unknown): void => {
    logs.push(detail === undefined ? message : `${message}: ${String(detail)}`);
  };
  const echo = createEchoModels();
  const harness = createServerHarness({
    directory,
    extensions: [
      { name: "bb.tools", tools: [waitTool.tool, progressTool().tool] },
    ],
    compaction: { keepRecentTokens: 1 },
    resolveModels: () => echo.models,
    onReport: reportProblem(log),
    onReopenedLate: () => {
      void bridge.reconcileAfterLateReopen();
    },
    log,
  });
  const bridge = createPiBridge({
    harness,
    delivery: quietResponse ? { mode: "final", quietResponse } : undefined,
    host: {
      emit: (threadId, batch) => {
        deltas.set(threadId, [...(deltas.get(threadId) ?? []), ...batch]);
      },
      requestInteraction: () => Promise.reject(new Error("not asked here")),
      callTool: () => Promise.reject(new Error("not called here")),
      modelsChanged: () => {},
      readAttachment: () => Promise.reject(new Error("no attachments")),
      writeAttachment: () => Promise.reject(new Error("no attachments")),
    },
    log,
    presenters: new Map([[waitTool.tool.name, DEFAULT_TOOL_PRESENTER]]),
    stops,
    stopLeftover: (memos) => {
      leftovers.push(memos);
    },
  });
  return { bridge, harness, deltas, logs, leftovers, stops };
}

const OPTIONS = { model: null, permissionMode: "full" };
let nextRequest = 0;

async function startThread(server: Server, threadId: string): Promise<string> {
  const identity = await server.bridge.threadStart({
    threadId,
    options: OPTIONS,
    dynamicTools: [],
    instructionMode: "append",
  } as never);
  return identity.providerThreadId;
}

async function say(
  server: Server,
  threadId: string,
  text: string,
  hidden = false,
): Promise<string> {
  nextRequest += 1;
  const clientRequestId = `creq_${nextRequest}`;
  await server.bridge.turnStart({
    threadId,
    providerThreadId: "",
    input: [
      {
        type: "text",
        text,
        mentions: [],
        ...(hidden ? { visibility: "agent-only" } : {}),
      },
    ],
    clientRequestId,
    options: OPTIONS,
  } as never);
  return clientRequestId;
}

function boundaries(server: Server, threadId: string): ThreadDelta[] {
  return (server.deltas.get(threadId) ?? []).filter(
    (delta) => delta.kind === "turn.boundary",
  );
}

function kinds(server: Server, threadId: string): string[] {
  return (server.deltas.get(threadId) ?? []).map((delta) => delta.kind);
}

function text(server: Server, threadId: string): string {
  return (server.deltas.get(threadId) ?? [])
    .map((delta) => (delta.kind === "item.textDelta" ? delta.text : ""))
    .join("");
}

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

function toolRunning(server: Server, threadId: string): boolean {
  return kinds(server, threadId).includes("item.progress");
}

async function liveWork(server: Server): Promise<ConversationId[]> {
  const harness = await server.harness.current();
  const inspection = await harness.inspect(PI_CONTEXT);
  return [
    ...new Set([
      ...inspection.submissions.map((submission) => submission.conversationId),
      ...inspection.tasks.map((task) => task.record.conversationId),
    ]),
  ];
}

describe("one pi-durable harness for the whole server", () => {
  let directory: string;
  let servers: Server[];

  function boot(quietResponse?: string): Server {
    const server = startServer(directory, quietResponse);
    servers.push(server);
    return server;
  }

  beforeEach(() => {
    (globalThis as Record<string, unknown>).__bbHarnessTestSeam = {};
    directory = mkdtempSync(join(tmpdir(), "bb-pi-one-harness-"));
    servers = [];
  });

  afterEach(async () => {
    (globalThis as Record<string, unknown>).__bbHarnessTestSeam = {};
    for (const server of servers) {
      await server.bridge.dispose?.();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  it("remembers agent-only delivery on replay and never swallows a human answer", async () => {
    const thread = "thr_hidden";
    const first = boot("echo: clear");
    const providerThreadId = await startThread(first, thread);
    const clientRequestId = await say(first, thread, "clear", true);
    await until("quiet check", () => boundaries(first, thread).length === 1);
    expect(boundaries(first, thread)).toMatchObject([{ status: "completed" }]);
    expect(text(first, thread)).toBe("");
    expect(kinds(first, thread)).toContain("usage");
    await first.bridge.dispose?.();
    const second = boot("echo: clear");
    expect(
      await second.bridge.recoverThreads?.({
        threads: [{ threadId: thread, providerThreadId, clientRequestId }],
      } as never),
    ).toEqual({ inFlight: [thread] });
    await until("quiet replay", () => boundaries(second, thread).length === 1);
    expect(text(second, thread)).toBe("");
    await say(second, thread, "alert", true);
    await until("alert", () => boundaries(second, thread).length === 2);
    await say(second, thread, "clear");
    await until("human", () => boundaries(second, thread).length === 3);
    expect(text(second, thread)).toBe("echo: alertecho: clear");
  });

  it("lets a person's turn post updates after a job notice joins it, and keeps quiet turns quiet", async () => {
    seam().echo = {
      answer: ({ messages }) => {
        const said = JSON.stringify(messages);
        if (!said.includes("job ended"))
          return { toolCall: { name: "wait", arguments: { seconds: 1 } } };
        if (!said.includes("Found it"))
          return {
            toolCall: { name: "send_update", arguments: { text: "Found it" } },
          };
        return { text: "done" };
      },
    };
    const server = boot("NO_UPDATE");
    const results = async (threadId: string, hidden: boolean) => {
      await startThread(server, threadId);
      await say(server, threadId, "look", hidden);
      await until("the wait", () => toolRunning(server, threadId));
      await server.bridge.notice(threadId, threadId + ":ended", "job ended");
      await until("the end", () => boundaries(server, threadId).length === 1);
      const conversation = await server.harness.conversationOf(threadId);
      const { messages } = (await conversation!.context(PI_CONTEXT))!;
      expect(JSON.stringify(messages)).toContain("job ended");
      return JSON.stringify(messages);
    };
    expect(await results("thr_person", false)).toContain("Update delivered");
    expect(await results("thr_quiet", true)).toContain("Not posted");
  });

  it("keeps every thread as a conversation in one file, and finds it again after a restart", async () => {
    const first = boot();
    const a = await startThread(first, "thr_a");
    const b = await startThread(first, "thr_b");
    expect(a).not.toBe(b);
    expect(await startThread(first, "thr_a")).toBe(a);
    const both = await Promise.all([
      startThread(first, "thr_c"),
      startThread(first, "thr_c"),
    ]);
    expect(both[0]).toBe(both[1]);
    await say(first, "thr_a", "hello");
    await until("the answer", () => boundaries(first, "thr_a").length === 1);
    expect(text(first, "thr_a")).toBe("echo: hello");
    expect(readdirSync(directory).sort()).toEqual(
      expect.arrayContaining([STORAGE_FILE_NAME]),
    );
    expect(
      readdirSync(directory).every((name) =>
        name.startsWith(STORAGE_FILE_NAME),
      ),
    ).toBe(true);
    await first.bridge.dispose?.();

    const second = boot();
    await expect(
      second.bridge.threadResume({
        threadId: "thr_a",
        providerThreadId: a,
      } as never),
    ).resolves.toEqual({ providerThreadId: a });
    await expect(
      second.bridge.threadResume({
        threadId: "thr_never",
        providerThreadId: "x",
      } as never),
    ).rejects.toThrow(/not in this server's storage/u);
    await say(second, "thr_a", "again");
    await until("the answer", () => boundaries(second, "thr_a").length === 1);
    expect(text(second, "thr_a")).toBe("echo: again");
  });

  it("keeps an edit inactive until its own thread resumes it, even after restart", async () => {
    const first = boot();
    const threadId = "thr_edit";
    const providerThreadId = await startThread(first, threadId);
    const clientRequestId = await say(first, threadId, "original");
    await until(
      "the original answer",
      () => boundaries(first, threadId).length === 1,
    );
    const prepared = await first.bridge.prepareMessageEdit!({
      threadId,
      providerThreadId,
      clientRequestId,
    });
    expect(prepared.providerThreadId).not.toBe(providerThreadId);
    const original = await first.harness.conversationOf(threadId);
    expect(
      JSON.stringify((await original?.context(PI_CONTEXT))?.messages),
    ).toContain("original");
    await first.bridge.dispose?.();

    const second = boot();
    const resume = (id: string) =>
      second.bridge.threadResume({
        threadId: id,
        providerThreadId: prepared.providerThreadId,
        providerThreadPrompted: true,
        dynamicTools: [],
        instructionMode: "append",
        options: {
          permissionMode: "full",
          permissionScope: "full",
          permissionEscalation: null,
          approvalReviewer: null,
        },
      });
    await expect(resume("thr_other")).rejects.toThrow(
      /not in this server's storage/u,
    );
    expect((await second.harness.conversationOf(threadId))?.id).toBe(
      original?.id,
    );
    await expect(resume(threadId)).resolves.toEqual(prepared);
    const fresh = await second.harness.conversationOf(threadId);
    expect(
      (await fresh?.context(PI_CONTEXT))?.messages.filter(
        (message) => message.role === "user",
      ),
    ).toEqual([]);
    expect(await second.harness.threadOf(original!.id)).toBeUndefined();
    expect(await second.harness.threadOf(fresh!.id)).toBe(threadId);
  });

  it("ends a fork at its checkpoint, or at the compaction when nothing else followed it", async () => {
    seam().echo = {
      answer: ({ messages }) =>
        JSON.stringify(messages.at(-1)).includes("apple apple")
          ? { text: "ok" }
          : undefined,
    };
    onTestFinished(() => {
      delete seam().echo;
    });
    const server = boot();
    const threadId = "thr_source";
    const sourceProviderThreadId = await startThread(server, threadId);
    const answered = async (message: string, turns: number) => {
      await say(server, threadId, message);
      await until(
        "the answer",
        () => boundaries(server, threadId).length === turns,
      );
      const end = boundaries(server, threadId).at(-1);
      return end?.kind === "turn.boundary" ? end.providerCheckpointId : null;
    };
    const fork = async (forkId: string, providerCheckpointId?: string) => {
      const prepared = await server.bridge.threadFork!({
        threadId: forkId,
        sourceThreadId: threadId,
        sourceProviderThreadId,
        ...(providerCheckpointId === undefined ? {} : { providerCheckpointId }),
      });
      const harness = await server.harness.current();
      const conversation = await harness.conversation(
        Number(
          prepared.providerThreadId.split(":")[1],
        ) as unknown as ConversationId,
        PI_CONTEXT,
      );
      return JSON.stringify(
        (await conversation?.context(PI_CONTEXT))?.messages,
      );
    };
    const long = "apple ".repeat(2_000);
    const first = await answered(long, 1);
    const second = await answered("pear", 2);
    expect(first).toMatch(/^\d+$/u);
    expect(Number(second)).toBeGreaterThan(Number(first));

    const early = await fork("thr_early", first!);
    expect(early).toContain("apple");
    expect(early).not.toContain("pear");
    expect(await fork("thr_late", second!)).toContain("apple apple");

    await server.bridge.turnStart({
      threadId,
      providerThreadId: sourceProviderThreadId,
      input: [
        {
          type: "text",
          text: "/compact",
          mentions: [
            {
              start: 0,
              end: 8,
              resource: {
                kind: "command",
                trigger: "/",
                name: "compact",
                source: "command",
                origin: "builtin",
                label: "compact",
                argumentHint: null,
              },
            },
          ],
        },
      ],
      clientRequestId: "creq_compact",
      options: OPTIONS,
    } as never);
    await until(
      "the compaction",
      () => boundaries(server, threadId).length === 3,
    );
    expect(kinds(server, threadId)).toContain("context.compacted");
    const compacted = await fork("thr_compacted", second!);
    expect(compacted).toContain("pear");
    expect(compacted.length).toBeLessThan(long.length);
    expect(await fork("thr_tip")).toBe(compacted);
    expect(await fork("thr_before", first!)).toContain("apple apple");

    await expect(fork("thr_nowhere", "999999")).rejects.toThrow(
      /not in the harness history/u,
    );
    expect(await server.harness.conversationOf("thr_early")).toBeUndefined();
  });

  it("starts a thread over in a new conversation once its conversation has been spoken to, as after a cleared context", async () => {
    const server = boot();
    const first = await startThread(server, "thr_cleared");
    expect(await startThread(server, "thr_cleared")).toBe(first);
    await say(server, "thr_cleared", "hello");
    await until(
      "the answer",
      () => boundaries(server, "thr_cleared").length === 1,
    );
    const spoken = await server.harness.conversationOf("thr_cleared");

    const second = await startThread(server, "thr_cleared");

    expect(second).not.toBe(first);
    expect(
      await server.harness.threadOf(spoken?.id as ConversationId),
    ).toBeUndefined();
    const fresh = await server.harness.conversationOf("thr_cleared");
    expect((await fresh?.context(PI_CONTEXT))?.messages).toEqual([]);
    expect(server.logs.join("\n")).toContain(
      `thread thr_cleared started a new conversation ${fresh?.id}: its conversation ${spoken?.id} was stopped and is no longer mapped`,
    );
    await say(server, "thr_cleared", "again");
    await until(
      "the answer",
      () => boundaries(server, "thr_cleared").length === 2,
    );
    const after = (await fresh?.context(PI_CONTEXT))?.messages ?? [];
    expect(after.filter((message) => message.role === "user")).toHaveLength(1);
  });

  it("stops a deleted thread's work and drops its mapping, and says what stays on disk", async () => {
    const server = boot();
    const providerThreadId = await startThread(server, "thr_gone");
    await startThread(server, "thr_kept");
    await say(server, "thr_gone", '/tool wait {"seconds":30}');
    await say(server, "thr_kept", '/tool wait {"seconds":2}');
    await until("the tool to run", () => toolRunning(server, "thr_gone"));
    const conversation = await server.harness.conversationOf("thr_gone");
    const sizeBefore = statSync(join(directory, STORAGE_FILE_NAME)).size;

    await server.bridge.threadDeleted("thr_gone");

    expect(boundaries(server, "thr_gone")).toMatchObject([
      { status: "interrupted" },
    ]);
    expect(await server.harness.conversationOf("thr_gone")).toBeUndefined();
    expect(
      await server.harness.threadOf(conversation?.id as ConversationId),
    ).toBeUndefined();
    expect(await liveWork(server)).not.toContain(conversation?.id);
    const harness = await server.harness.current();
    expect(
      await harness.conversation(
        conversation?.id as ConversationId,
        PI_CONTEXT,
      ),
    ).toBeDefined();
    expect(
      statSync(join(directory, STORAGE_FILE_NAME)).size,
    ).toBeGreaterThanOrEqual(sizeBefore);
    expect(server.logs.join("\n")).toContain(
      "pi-durable cannot delete a conversation",
    );

    await until("the other thread", () => {
      return boundaries(server, "thr_kept").length === 1;
    });
    expect(boundaries(server, "thr_kept")).toMatchObject([
      { status: "completed" },
    ]);
    await expect(startThread(server, "thr_gone")).resolves.not.toBe(
      providerThreadId,
    );
    await server.bridge.threadDeleted("thr_unknown");
  });

  it("carries on what core still waits for after a crash and stops the rest", async () => {
    const first = boot();
    await startThread(first, "thr_wanted");
    await startThread(first, "thr_dropped");
    const wanted = await say(first, "thr_wanted", '/tool wait {"seconds":2}');
    await say(first, "thr_dropped", '/tool wait {"seconds":30}');
    await until(
      "both tools to run",
      () =>
        toolRunning(first, "thr_wanted") && toolRunning(first, "thr_dropped"),
    );
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    seam().crashOnClose = false;

    const second = boot();
    const dropped = await second.harness.conversationOf("thr_dropped");
    expect(await liveWork(second)).toContain(dropped?.id);
    await expect(
      second.bridge.recoverThreads?.({
        threads: [
          {
            threadId: "thr_wanted",
            providerThreadId: "",
            clientRequestId: wanted,
          },
          {
            threadId: "thr_unknown",
            providerThreadId: "",
            clientRequestId: null,
          },
        ],
      } as never),
    ).resolves.toEqual({ inFlight: ["thr_wanted"] });
    await until(
      "the wanted turn",
      () => boundaries(second, "thr_wanted").length === 1,
    );
    expect(boundaries(second, "thr_wanted")).toMatchObject([
      { status: "completed" },
    ]);
    expect(text(second, "thr_wanted")).toContain("Waited 2 seconds.");
    await until("the leftover to stop", async () => {
      return !(await liveWork(second)).includes(dropped?.id as ConversationId);
    });
    expect(second.deltas.get("thr_dropped")).toBeUndefined();
    expect(second.logs.join("\n")).toContain(
      "thread thr_dropped had work in the agent's storage that bb no longer waits for",
    );
    await say(second, "thr_dropped", "still usable");
    await until(
      "the next answer",
      () => boundaries(second, "thr_dropped").length === 1,
    );
    expect(text(second, "thr_dropped")).toBe("echo: still usable");
  });

  it("stops persisted tool work when a thread is interrupted before replay", async () => {
    const first = boot();
    await startThread(first, "thr_stopped");
    await say(first, "thr_stopped", '/tool wait {"seconds":30}');
    await until("the tool to run", () => toolRunning(first, "thr_stopped"));
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    seam().crashOnClose = false;

    const second = boot();
    await second.bridge.threadStop({
      threadId: "thr_stopped",
      providerThreadId: "",
      intent: "interrupt",
      activeTurnId: null,
    });
    expect(second.leftovers).toContainEqual(
      expect.objectContaining({ "wait.startedAt": expect.any(Number) }),
    );
  });

  it("with nothing to recover, the empty call still stops leftover work", async () => {
    const first = boot();
    await startThread(first, "thr_left");
    await say(first, "thr_left", '/tool wait {"seconds":30}');
    await until("the tool to run", () => toolRunning(first, "thr_left"));
    seam().crashOnClose = true;
    await first.bridge.dispose?.();
    seam().crashOnClose = false;

    const second = boot();
    await expect(
      second.bridge.recoverThreads?.({ threads: [] }),
    ).resolves.toEqual({ inFlight: [] });
    await until("the leftover to stop", async () => {
      return (await liveWork(second)).length === 0;
    });
    expect(second.leftovers).toContainEqual(
      expect.objectContaining({ "wait.startedAt": expect.any(Number) }),
    );
    const conversation = await second.harness.conversationOf("thr_left");
    expect(
      conversation !== undefined && second.stops.requested(conversation.id),
    ).toBe(true);
  });

  it("reopens the harness after a storage failure and every running turn carries on", async () => {
    let failing: { fail(error: unknown): void } | null = null;
    let opens = 0;
    seam().opened = (harness) => {
      failing = harness;
      opens += 1;
    };
    const server = boot();
    const threads = ["thr_1", "thr_2", "thr_3"];
    for (const threadId of threads) {
      await startThread(server, threadId);
    }
    await say(server, "thr_1", '/tool wait {"seconds":2}');
    await say(server, "thr_2", "/long 80");
    await say(server, "thr_3", '/tool wait {"seconds":3}');
    await until(
      "all three to be in flight",
      () =>
        toolRunning(server, "thr_1") &&
        toolRunning(server, "thr_3") &&
        text(server, "thr_2").includes("word11"),
    );
    expect(opens).toBe(1);

    (failing as { fail(error: unknown): void } | null)?.fail(
      new Error("disk I/O error"),
    );

    await until(
      "every turn to end",
      () => threads.every((id) => boundaries(server, id).length === 1),
      40_000,
    );
    expect(opens).toBe(2);
    for (const threadId of threads) {
      expect(boundaries(server, threadId)).toMatchObject([
        { status: "completed" },
      ]);
      expect(
        kinds(server, threadId).filter((kind) => kind === "turn.open"),
      ).toHaveLength(1);
    }
    expect(text(server, "thr_1")).toContain("Waited 2 seconds.");
    expect(text(server, "thr_2")).toMatch(/word80\nend of the long reply$/u);
    const progress = (server.deltas.get("thr_3") ?? []).flatMap((delta) =>
      delta.kind === "item.progress" ? [delta.message] : [],
    );
    expect(new Set(progress).size).toBe(progress.length);
    expect(server.logs.join("\n")).toContain(
      "the agent's storage failed and is being reopened: Error: disk I/O error",
    );
    await say(server, "thr_1", "after the failure");
    await until(
      "the next answer",
      () => boundaries(server, "thr_1").length === 2,
    );
  }, 60_000);

  it("fails the running turns with the reason when the storage cannot be reopened, and works again once it can", async () => {
    let failing: { fail(error: unknown): void } | null = null;
    seam().opened = (harness) => {
      failing = harness;
    };
    const server = boot();
    await startThread(server, "thr_1");
    await startThread(server, "thr_2");
    await say(server, "thr_1", '/tool wait {"seconds":30}');
    await until("the tool to run", () => toolRunning(server, "thr_1"));

    seam().opening = () => {
      throw new Error("unable to open database file");
    };
    (failing as { fail(error: unknown): void } | null)?.fail(
      new Error("disk I/O error"),
    );
    await until(
      "the turn to fail",
      () => boundaries(server, "thr_1").length === 1,
      20_000,
    );
    expect(boundaries(server, "thr_1")).toMatchObject([
      {
        status: "failed",
        error: {
          message:
            "The agent's storage failed and could not be reopened: unable to open database file",
        },
      },
    ]);
    await expect(say(server, "thr_2", "while it is down")).rejects.toThrow(
      /unable to open database file/u,
    );

    seam().opening = undefined;
    await say(server, "thr_2", "now it is back");
    await until("the answer", () => boundaries(server, "thr_2").length === 1);
    expect(text(server, "thr_2")).toBe("echo: now it is back");
    await until("the abandoned work to stop", async () => {
      return (await liveWork(server)).length === 0;
    });
    await say(server, "thr_1", "and the failed thread too");
    await until("its answer", () => boundaries(server, "thr_1").length === 2);
    expect(text(server, "thr_1")).toContain("echo: and the failed thread too");
  }, 60_000);
});
