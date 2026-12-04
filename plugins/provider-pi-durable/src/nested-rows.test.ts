import type { ConversationId } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { SCRIPT_PRESENTER, SCRIPT_TOOL_NAME } from "./code-mode.js";
import { createNestedCalls, parentCallIdOf } from "./nested-calls.js";
import {
  DEFAULT_TOOL_PRESENTER,
  RunTranslator,
  type RunView,
  type ToolResultView,
  type TranscriptEntry,
} from "./translate.js";

const CONVERSATION = 7 as ConversationId;

function script(id: number, callId: string): TranscriptEntry {
  return {
    id,
    kind: "pi.assistant",
    byTaskId: 10,
    model: [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: callId,
            name: "codemode",
            arguments: { code: "return 1" },
          },
        ],
        stopReason: "toolUse",
      },
    ],
  };
}

function result(
  id: number,
  callId: string,
  calls: Record<string, unknown>[],
): TranscriptEntry {
  return {
    id,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId: callId,
        content: [{ type: "text", text: "Script completed" }],
        details: { calls },
      },
    ],
  };
}

function view(entries: TranscriptEntry[], live: RunView["live"] = {}): RunView {
  return { entries, live, usageByModel: {} };
}

function lines(deltas: ReturnType<RunTranslator["sync"]>): string[] {
  return deltas.flatMap((delta) => {
    if (delta.kind !== "item.open" && delta.kind !== "item.close") {
      return [];
    }
    const status = delta.kind === "item.close" ? ` ${delta.status}` : "";
    const item = delta.item as {
      tool?: string;
      result?: unknown;
      error?: string;
    };
    const said = item.result ?? item.error;
    return [
      `${delta.kind} ${delta.key.providerItemId} under ${delta.key.parentRef ?? "nothing"}${status}${said === undefined ? "" : ` "${String(said)}"`}`,
    ];
  });
}

function known(text: string): ToolResultView {
  return { text, isError: false, details: null, durationMs: 3, codes: [] };
}

function withRecords(records: Record<string, ToolResultView>) {
  return {
    result: (callId: string) =>
      records[callId] === undefined
        ? undefined
        : {
            callId,
            name: "wait",
            arguments: { seconds: 1 },
            result: records[callId],
          },
    childrenOf: (parentCallId: string) =>
      Object.keys(records)
        .filter((callId) => parentCallIdOf(callId) === parentCallId)
        .map((callId) => ({
          callId,
          name: "wait",
          arguments: { seconds: 1 },
          result: records[callId] ?? known(""),
        })),
    forget: () => undefined,
  };
}

function shown(deltas: ReturnType<RunTranslator["sync"]>): string[] {
  return deltas.flatMap((delta) =>
    delta.kind === "item.open" || delta.kind === "item.close"
      ? [
          `${delta.kind} ${delta.item.type}: ${
            delta.presentation === undefined
              ? "as the app shows it"
              : `${delta.presentation.label.pending} / ${delta.presentation.label.completed}`
          }`,
        ]
      : [],
  );
}

function translator(nested?: ReturnType<typeof withRecords>): RunTranslator {
  return new RunTranslator({
    clientRequestId: null,
    contextWindow: null,
    presenterFor: () => DEFAULT_TOOL_PRESENTER,
    startEntryId: 0,
    ...(nested === undefined ? {} : { nested }),
  });
}

describe("rows of a script's nested calls", () => {
  it("says a script is a script, at its start and at its end, and leaves other tools as the app shows them", () => {
    const run = new RunTranslator({
      clientRequestId: null,
      contextWindow: null,
      presenterFor: (name) =>
        name === SCRIPT_TOOL_NAME ? SCRIPT_PRESENTER : DEFAULT_TOOL_PRESENTER,
      startEntryId: 0,
      nested: withRecords({ "s1/c1": known("Waited 1 second.") }),
    });
    expect(
      shown([
        ...run.sync(view([script(1, "s1")])),
        ...run.sync(
          view([script(1, "s1"), result(2, "s1", [{ id: 1, name: "wait" }])]),
        ),
      ]),
    ).toEqual([
      "item.open tool: Running script / Ran script",
      "item.open tool: as the app shows it",
      "item.close tool: as the app shows it",
      "item.close tool: Running script / Ran script",
    ]);
  });

  it("opens a nested call under its script when it appears and closes it with its real result when it is done", () => {
    const run = translator(withRecords({ "s1/c1": known("Waited 1 second.") }));
    expect(
      lines(
        run.sync(
          view([script(1, "s1")], {
            nestedTools: [
              {
                callId: "s1/c1",
                parentCallId: "s1",
                name: "wait",
                status: "running",
                arguments: { seconds: 1 },
              },
            ],
          }),
        ),
      ),
    ).toEqual([
      "item.open tool:s1 under nothing",
      "item.open tool:s1/c1 under tool:s1",
    ]);
    expect(
      lines(
        run.sync(
          view([script(1, "s1")], {
            nestedTools: [
              {
                callId: "s1/c1",
                parentCallId: "s1",
                name: "wait",
                status: "done",
                summary: { isError: false, durationMs: 1000 },
              },
            ],
          }),
        ),
      ),
    ).toEqual([
      'item.close tool:s1/c1 under tool:s1 completed "Waited 1 second."',
    ]);
    expect(
      lines(
        run.sync(
          view([
            script(1, "s1"),
            result(2, "s1", [
              { id: 1, name: "wait", args: "{}", status: "ok" },
            ]),
          ]),
        ),
      ),
    ).toEqual([
      'item.close tool:s1 under nothing completed "Script completed"',
    ]);
  });

  it("gives a call that was never seen while it ran a row of its own when the script ends, from what was recorded of it", () => {
    const run = translator(withRecords({ "s1/c2": known("second") }));
    run.sync(view([script(1, "s1")]));
    expect(
      lines(
        run.sync(
          view([
            script(1, "s1"),
            result(2, "s1", [
              {
                id: 1,
                name: "wait",
                args: '{"seconds":1}',
                status: "error",
                error: "it failed",
              },
              { id: 2, name: "wait", args: '{"seconds":1}', status: "ok" },
              {
                id: 3,
                name: "wait",
                args: '{"seconds":9}',
                status: "cancelled",
              },
            ]),
          ]),
        ),
      ),
    ).toEqual([
      "item.open tool:s1/c1 under tool:s1",
      'item.close tool:s1/c1 under tool:s1 failed "it failed"',
      "item.open tool:s1/c2 under tool:s1",
      'item.close tool:s1/c2 under tool:s1 completed "second"',
      "item.open tool:s1/c3 under tool:s1",
      'item.close tool:s1/c3 under tool:s1 interrupted "The script ended before this call finished, so it was stopped."',
      'item.close tool:s1 under nothing completed "Script completed"',
    ]);
  });

  it("closes a done call from its summary when nothing else is known of it, and a call still open when the run is stopped as interrupted", () => {
    const run = translator();
    run.sync(
      view([script(1, "s1")], {
        nestedTools: [
          {
            callId: "s1/c1",
            parentCallId: "s1",
            name: "wait",
            status: "done",
            summary: { isError: true, error: "no such thing" },
          },
          {
            callId: "s1/c2",
            parentCallId: "s1",
            name: "wait",
            status: "running",
          },
        ],
      }),
    );
    expect(
      lines(run.finish(view([script(1, "s1")]), { status: "interrupted" })),
    ).toEqual([
      'item.close tool:s1 under nothing interrupted "Interrupted"',
      'item.close tool:s1/c2 under tool:s1 interrupted "Interrupted"',
    ]);
  });
});

describe("what is recorded of nested calls", () => {
  it("keeps results per conversation and forgets a script's calls when asked", () => {
    const nested = createNestedCalls();
    expect(nested.hooks).toHaveLength(1);
    expect(nested.of(CONVERSATION).result("s1/c1")).toBeUndefined();
    expect(nested.of(CONVERSATION).childrenOf("s1")).toEqual([]);
    nested.of(CONVERSATION).forget("s1");
    nested.clear(CONVERSATION);
    expect(parentCallIdOf("s1/c1/c2")).toBe("s1/c1");
    expect(parentCallIdOf("s1")).toBeUndefined();
  });
});
