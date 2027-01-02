import { describe, expect, it } from "vitest";
import {
  isForAgentOnly,
  DEFAULT_TOOL_PRESENTER,
  RunTranslator,
  type RunView,
  type TranscriptEntry,
  type TranscriptMessage,
  withoutHarnessBlock,
} from "./translate.js";

const USAGE = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 15,
};

function translator(): RunTranslator {
  return new RunTranslator({
    clientRequestId: "creq_1",
    contextWindow: 1000,
    presenterFor: () => DEFAULT_TOOL_PRESENTER,
    startEntryId: 8,
  });
}

function assistant(
  id: number,
  task: number,
  text: string,
  stopReason: string,
): TranscriptEntry {
  return {
    id,
    kind: "pi.assistant",
    byTaskId: task,
    model: [
      {
        role: "assistant",
        content: [{ type: "text", text }],
        stopReason,
        usage: USAGE,
      },
    ],
  };
}

function partial(text: string): TranscriptMessage {
  return { role: "assistant", content: [{ type: "text", text }] };
}

function view(entries: TranscriptEntry[], live: RunView["live"] = {}): RunView {
  return { entries, live, usageByModel: { "echo/echo-1": USAGE } };
}

function summary(deltas: ReturnType<RunTranslator["sync"]>): string[] {
  return deltas.map((delta) => {
    const key =
      "key" in delta && delta.key.providerItemId !== undefined
        ? ` ${delta.key.providerItemId}`
        : "";
    const text =
      "text" in delta && delta.text !== undefined ? ` "${delta.text}"` : "";
    const status = "status" in delta ? ` ${delta.status}` : "";
    return `${delta.kind}${key}${text}${status}`;
  });
}

describe("RunTranslator", () => {
  it("delivers a progress entry once, even on replay, without repeating it as the final reply", () => {
    const options = {
      clientRequestId: "creq_1",
      contextWindow: 1000,
      presenterFor: () => DEFAULT_TOOL_PRESENTER,
      startEntryId: 8,
    } as const;
    const update = {
      id: 9,
      kind: "bb.agent-progress",
      data: { text: "One issue found." },
    };
    const last = assistant(12, 11, "One issue found.", "stop");
    const run = new RunTranslator({
      ...options,
      delivery: { mode: "final", progress: true },
    });
    const deltas = run.sync(view([update]));
    expect(deltas.filter((d) => d.kind === "item.textClose")).toMatchObject([
      {
        key: { providerItemId: "message:progress:9" },
        text: update.data.text,
        channel: "agentMessage",
      },
    ]);
    expect(run.sync(view([update]))).toEqual([]);
    expect(
      run
        .finish(view([update, last]), { status: "completed", answer: 12 })
        .some((d) => d.kind === "item.textClose"),
    ).toBe(false);
    const ordinary = new RunTranslator({
      ...options,
      delivery: { mode: "final" },
    });
    expect(
      ordinary.sync(view([update])).some((d) => d.kind === "item.textClose"),
    ).toBe(false);
    const steered = new RunTranslator({
      ...options,
      delivery: { mode: "final", progress: true },
    });
    steered.sync(view([update]));
    expect(
      steered
        .finish(
          view([
            update,
            { id: 10, kind: "bb.steer", data: { requestId: "creq_2" } },
            last,
          ]),
          { status: "completed", answer: 12 },
        )
        .filter((d) => d.kind === "item.textClose"),
    ).toMatchObject([{ channel: "agentMessage", text: update.data.text }]);
  });
  it("keeps tools live but only publishes the settled answer in final delivery mode", () => {
    const run = new RunTranslator({
      clientRequestId: "creq_1",
      contextWindow: 1000,
      presenterFor: () => DEFAULT_TOOL_PRESENTER,
      startEntryId: 8,
      delivery: { mode: "final", quietResponse: "NO_UPDATE" },
    });
    const checking = assistant(10, 11, "Checking", "toolUse");
    checking.model = [
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking" },
          { type: "toolCall", id: "call_1", name: "lookup", arguments: {} },
        ],
        stopReason: "toolUse",
      },
    ];
    const before = run.sync(
      view([checking], {
        run: { taskId: 12 },
        generation: { message: partial("draft") },
      }),
    );
    expect(
      before.some(
        (d) => d.kind === "item.open" && d.key.providerItemId === "tool:call_1",
      ),
    ).toBe(true);
    expect(
      before.some(
        (d) => d.kind === "item.open" && d.item.type === "agentMessage",
      ),
    ).toBe(false);
    const last = view([
      checking,
      assistant(14, 12, "provisional answer", "stop"),
      assistant(16, 13, "final answer", "stop"),
    ]);
    expect(run.sync(last)).toEqual([]);
    const end = run.finish(last, { status: "completed", answer: 16 });
    expect(end.filter((d) => d.kind === "item.textClose")).toMatchObject([
      { text: "final answer", channel: "agentMessage" },
    ]);
    expect(run.finish(last, { status: "completed", answer: 16 })).toEqual([]);
  });
  it("does not mute the reply after a human steer joins a quiet turn", () => {
    const run = new RunTranslator({
      clientRequestId: "creq_1",
      contextWindow: 1000,
      presenterFor: () => DEFAULT_TOOL_PRESENTER,
      startEntryId: 8,
      delivery: { mode: "final", quietResponse: "NO_UPDATE" },
    });
    const result = run.finish(
      view([
        { id: 8, kind: "bb.agent-only" },
        { id: 9, kind: "bb.steer", data: { requestId: "creq_2" } },
        assistant(11, 10, "NO_UPDATE", "stop"),
      ]),
      { status: "completed", answer: 11 },
    );
    expect(result.filter((d) => d.kind === "item.textClose")).toMatchObject([
      { text: "NO_UPDATE" },
    ]);
  });

  it("stays quiet when only bb joins a quiet turn", () => {
    const says = (joined: Record<string, unknown>[]) =>
      new RunTranslator({
        clientRequestId: "creq_1",
        contextWindow: 1000,
        presenterFor: () => DEFAULT_TOOL_PRESENTER,
        startEntryId: 8,
        delivery: { mode: "final", quietResponse: "NO_UPDATE" },
      })
        .finish(
          view([
            { id: 8, kind: "bb.agent-only" },
            ...joined,
            assistant(12, 11, "NO_UPDATE", "stop"),
          ] as never),
          { status: "completed", answer: 12 },
        )
        .filter((d) => d.kind === "item.textClose").length;
    const report = {
      id: 9,
      kind: "bb.steer",
      data: { requestId: "creq_2", agentOnly: true },
    };
    const job = {
      id: 10,
      kind: "bb.notice",
      data: { requestId: "bb-notice:1" },
    };
    const person = { id: 10, kind: "bb.steer", data: { requestId: "creq_3" } };
    expect(says([report])).toBe(0);
    expect(says([report, job])).toBe(0);
    expect(says([report, person])).toBe(1);
  });

  it("knows bb's and other agents' messages from a person's", () => {
    const text = (text: string, visibility?: string) => ({
      type: "text",
      text,
      visibility,
    });
    const report = text("[bb system]\n\n@thread:thr_1 completed:\n\nDone");
    const agent = text("[bb message from thread:thr_2]\n\nFiles received.");
    expect(isForAgentOnly([report])).toBe(true);
    expect(isForAgentOnly([agent])).toBe(true);
    expect(isForAgentOnly([agent, text("and check this")])).toBe(false);
    expect(isForAgentOnly([report, text("context", "agent-only")])).toBe(true);
    expect(isForAgentOnly([report, text("and check this")])).toBe(false);
    expect(isForAgentOnly([text("what does [bb system] mean?")])).toBe(false);
    expect(isForAgentOnly([])).toBe(false);
  });

  it("opens the turn once and streams a partial into the item its entry closes", () => {
    const run = translator();
    expect(summary(run.sync(view([], { run: { taskId: 10 } })))).toEqual([
      "input.accepted",
      "turn.open",
    ]);
    expect(
      summary(
        run.sync(
          view([], {
            run: { taskId: 10 },
            generation: { message: partial("Hel") },
          }),
        ),
      ),
    ).toEqual(["item.open message:10:0", 'item.textDelta message:10:0 "Hel"']);
    expect(
      summary(
        run.sync(
          view([], {
            run: { taskId: 10 },
            generation: { message: partial("Hello") },
          }),
        ),
      ),
    ).toEqual(['item.textDelta message:10:0 "lo"']);
    const done = view([assistant(12, 10, "Hello there", "stop")]);
    expect(summary(run.finish(done, { status: "completed" }))).toEqual([
      'item.textDelta message:10:0 " there"',
      'item.textClose message:10:0 "Hello there"',
      "usage",
      "contextWindow",
      "turn.boundary completed",
    ]);
    expect(run.sync(done)).toEqual([]);
  });

  it("carries a cut-off answer on in the same item when the retried attempt repeats it", () => {
    const run = translator();
    run.sync(
      view([], {
        run: { taskId: 10 },
        generation: { message: partial("The quick brown") },
      }),
    );
    const aborted = assistant(12, 10, "The quick", "aborted");
    expect(summary(run.sync(view([aborted], { run: { taskId: 10 } })))).toEqual(
      [],
    );
    expect(
      summary(
        run.sync(
          view([aborted], {
            run: { taskId: 10 },
            generation: { message: partial("The qu") },
          }),
        ),
      ),
    ).toEqual([]);
    expect(
      summary(
        run.sync(
          view([aborted], {
            run: { taskId: 10 },
            generation: { message: partial("The quick brown fox") },
          }),
        ),
      ),
    ).toEqual(['item.textDelta message:10:0 " fox"']);
    expect(
      summary(
        run.finish(
          view([aborted, assistant(13, 10, "The quick brown fox", "stop")]),
          { status: "completed" },
        ),
      ),
    ).toEqual([
      'item.textClose message:10:0 "The quick brown fox"',
      "usage",
      "contextWindow",
      "turn.boundary completed",
    ]);
  });

  it("replays a finished run from its entries alone", () => {
    const run = translator();
    expect(
      summary(
        run.finish(
          view([
            assistant(12, 10, "The quick", "aborted"),
            assistant(13, 10, "The quick brown fox", "stop"),
          ]),
          { status: "completed" },
        ),
      ),
    ).toEqual([
      "input.accepted",
      "turn.open",
      "item.open message:10:0",
      'item.textDelta message:10:0 "The quick"',
      'item.textDelta message:10:0 " brown fox"',
      'item.textClose message:10:0 "The quick brown fox"',
      "usage",
      "contextWindow",
      "turn.boundary completed",
    ]);
  });

  it("closes a cut-off answer and starts another item when the retry says something else", () => {
    const run = translator();
    run.sync(
      view([], {
        run: { taskId: 10 },
        generation: { message: partial("The quick") },
      }),
    );
    expect(
      summary(
        run.sync(
          view([assistant(12, 10, "The quick", "aborted")], {
            run: { taskId: 10 },
            generation: { message: partial("A slow") },
          }),
        ),
      ),
    ).toEqual([
      'item.textClose message:10:0 "The quick"',
      "item.open message:10:0~2",
      'item.textDelta message:10:0~2 "A slow"',
    ]);
  });

  it("opens a tool item from the answer, reports its output and closes it with the result", () => {
    const run = translator();
    const call: TranscriptEntry = {
      id: 12,
      kind: "pi.assistant",
      byTaskId: 10,
      model: [
        {
          role: "assistant",
          stopReason: "toolUse",
          usage: USAGE,
          content: [
            { type: "text", text: "Calling wait." },
            {
              type: "toolCall",
              id: "call-1",
              name: "wait",
              arguments: { seconds: 2 },
            },
          ],
        },
      ],
    };
    const opened = run.sync(
      view([call], {
        run: { taskId: 10 },
        tools: [
          {
            callId: "call-1",
            name: "wait",
            status: "running",
            output: "starting\nwaited 1s of 2s  \r\n\n",
          },
        ],
      }),
    );
    expect(summary(opened).slice(2)).toEqual([
      "item.open message:10:0",
      'item.textDelta message:10:0 "Calling wait."',
      'item.textClose message:10:0 "Calling wait."',
      "item.open tool:call-1",
      "item.progress tool:call-1",
    ]);
    expect(opened.find((item) => item.kind === "item.progress")).toMatchObject({
      message: "waited 1s of 2s",
    });
    const result: TranscriptEntry = {
      id: 14,
      kind: "pi.tool-result",
      byTaskId: 13,
      model: [
        {
          role: "toolResult",
          toolCallId: "call-1",
          isError: false,
          content: [{ type: "text", text: "Waited 2 seconds." }],
        },
      ],
    };
    const closed = run.sync(view([call, result], { run: { taskId: 15 } }));
    expect(closed).toEqual([
      {
        kind: "item.close",
        key: { providerItemId: "tool:call-1" },
        status: "completed",
        resultText: "Waited 2 seconds.",
        item: {
          type: "tool",
          tool: "wait",
          args: { seconds: 2 },
          result: "Waited 2 seconds.",
        },
      },
    ]);
  });

  it("shows a compaction the run waits for while it runs, and any compaction once its summary is in place", () => {
    const waited = translator();
    waited.sync(view([], { run: { taskId: 10 } }));
    const compacting = {
      run: { taskId: 10 },
      compactions: [{ taskId: 11, blocking: true }],
    };
    expect(summary(waited.sync(view([], compacting)))).toEqual(["item.open"]);
    expect(waited.sync(view([], compacting))).toEqual([]);
    const placed: TranscriptEntry = { id: 12, kind: "pi.compaction" };
    expect(
      summary(waited.sync(view([placed], { run: { taskId: 10 } }))),
    ).toEqual(["item.close completed", "context.compacted"]);
    expect(waited.sync(view([placed], { run: { taskId: 10 } }))).toEqual([]);

    const behind = translator();
    behind.sync(view([], { run: { taskId: 10 } }));
    expect(
      behind.sync(
        view([], {
          run: { taskId: 10 },
          compactions: [{ taskId: 11, blocking: false }],
        }),
      ),
    ).toEqual([]);
    expect(
      summary(
        behind.finish(
          view([assistant(12, 10, "Done", "stop"), { ...placed, id: 13 }]),
          { status: "completed" },
        ),
      ),
    ).toEqual([
      "item.open message:10:0",
      'item.textDelta message:10:0 "Done"',
      'item.textClose message:10:0 "Done"',
      "context.compacted",
      "usage",
      "contextWindow",
      "turn.boundary completed",
    ]);

    const failed = translator();
    failed.sync(view([], compacting));
    expect(
      summary(
        failed.finish(view([], { run: { taskId: 10 } }), {
          status: "failed",
          message: "Compaction failed: overloaded",
        }),
      ),
    ).toEqual(["item.close failed", "provider.error", "turn.boundary failed"]);

    const earlier = translator();
    expect(
      summary(
        earlier.sync(view([{ ...placed, id: 8 }], { run: { taskId: 10 } })),
      ),
    ).toEqual(["input.accepted", "turn.open"]);
  });

  it("settles what a stopped run left open", () => {
    const run = translator();
    run.sync(
      view([], {
        run: { taskId: 10 },
        generation: { message: partial("Half an ans") },
      }),
    );
    expect(
      summary(
        run.finish(view([assistant(12, 10, "Half an ans", "aborted")]), {
          status: "interrupted",
        }),
      ),
    ).toEqual([
      'item.textClose message:10:0 "Half an ans"',
      "turn.boundary interrupted",
    ]);
    expect(run.finished).toBe(true);
  });
});

describe("RunTranslator pictures", () => {
  it("shows each picture a call showed the model as an image item after the call's, once, under a key a replay repeats", () => {
    const call: TranscriptEntry = {
      id: 9,
      kind: "pi.assistant",
      byTaskId: 10,
      model: [
        {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call_1", name: "codemode", arguments: {} },
          ],
          stopReason: "toolUse",
          usage: USAGE,
        },
      ],
    };
    const result: TranscriptEntry = {
      id: 10,
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult",
          toolCallId: "call_1",
          content: [{ type: "text", text: "Script completed" }],
          details: {
            calls: [],
            shownPictures: [
              { path: "agent/abc/shot-1.png", mimeType: "image/png" },
              { path: "agent/def/picture-2.png", mimeType: "image/png" },
            ],
          },
        },
      ],
    };
    const replay = () => {
      const run = translator();
      return run.sync(view([call, result], { run: { taskId: 10 } }));
    };
    const deltas = replay();
    expect(summary(deltas).slice(2)).toEqual([
      "item.open tool:call_1",
      "item.close tool:call_1 completed",
      "item.open picture:call_1:0",
      "item.close picture:call_1:0 completed",
      "item.open picture:call_1:1",
      "item.close picture:call_1:1 completed",
    ]);
    expect(
      deltas.flatMap((delta) =>
        delta.kind === "item.close" && delta.item.type === "imageView"
          ? [delta.item.path]
          : [],
      ),
    ).toEqual(["agent/abc/shot-1.png", "agent/def/picture-2.png"]);
    expect(summary(replay())).toEqual(summary(deltas));
  });
});

describe("withoutHarnessBlock", () => {
  it("shows what pi-durable said about a call without the wrapper it adds for the model", () => {
    const blocked = [
      {
        code: "blocked",
        severity: "error",
        message: "Tool call blocked: no",
      },
    ];
    expect(
      withoutHarnessBlock(
        "<harness>\n[error] Tool call blocked: no\n</harness>",
        blocked,
      ),
    ).toBe("Tool call blocked: no");
    expect(
      withoutHarnessBlock(
        "partial output\n<harness>\n[error] Tool call blocked: no\n</harness>",
        blocked,
      ),
    ).toBe("partial output\nTool call blocked: no");
    expect(withoutHarnessBlock("plain", [])).toBe("plain");
    expect(withoutHarnessBlock("<harness>other</harness>", blocked)).toBe(
      "<harness>other</harness>",
    );
  });
});
