// The projector a follower of a thread uses keeps what it made of the entries from one view to
// the next. It must answer exactly as projecting each view afresh does, and must never change a
// chat it handed out: the follower diffs the next one against it.
import type { ConversationView, EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
  activeEntries,
  chatProjector,
  projectChat,
  STOP_ENTRY,
} from "../src/thread/project.ts";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("a follower's projector", () => {
  it("projects every view as projectChat does, and never changes what it returned", () => {
    const rows = (kind: string, data: unknown) =>
      kind === "x.row"
        ? { title: String((data as { n: number }).n) }
        : undefined;
    let frames = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed);
      const pick = <T>(list: readonly T[]): T =>
        list[Math.floor(next() * list.length)]!;
      let id = 1;
      let t = 1000;
      let entries: EntryRecord[] = [];
      const calls: string[] = [];
      const add = (kind: string, model?: unknown[], data?: unknown) => {
        entries = [
          ...entries,
          {
            id: id++,
            conversationId: "c",
            kind,
            model,
            data,
          } as unknown as EntryRecord,
        ];
      };
      const project = chatProjector(rows);
      const told: { state: ReturnType<typeof projectChat>; copy: string }[] =
        [];
      for (let step = 0; step < 80; step++) {
        const roll = next();
        if (roll < 0.1)
          add("pi.user", [
            {
              role: "user",
              content: [{ type: "text", text: `hi ${step}` }],
              timestamp: t++,
            },
          ]);
        else if (roll < 0.2) {
          const made = Array.from(
            { length: 1 + Math.floor(next() * 3) },
            () => `call${id}-${Math.floor(next() * 1000)}`,
          );
          calls.push(...made);
          add("pi.assistant", [
            {
              role: "assistant",
              content: [
                { type: "text", text: `t${step}` },
                ...made.map((c) => ({
                  type: "toolCall",
                  id: c,
                  name: "bash",
                  arguments: { n: step },
                })),
              ],
              provider: "p",
              model: "m",
              stopReason: pick(["toolUse", "stop", "error", "aborted"]),
              errorMessage: "boom",
              timestamp: t++,
              durationMs: 5,
            },
          ]);
        } else if (roll < 0.3 && calls.length > 0) {
          add(
            "pi.tool-result",
            [
              {
                role: "toolResult",
                toolCallId: pick(calls),
                toolName: "bash",
                content: [{ type: "text", text: `out${step}` }],
                isError: next() < 0.2,
                timestamp: t++,
                ...(next() < 0.5 ? { durationMs: 3 } : {}),
              },
            ],
            next() < 0.2 ? { diagnostics: [{ code: "aborted" }] } : undefined,
          );
        } else if (roll < 0.34) add(STOP_ENTRY, undefined, { at: t++ });
        else if (roll < 0.37) add("x.row", undefined, { n: step });
        else if (roll < 0.39)
          add("pi.compaction", [
            {
              role: "user",
              content: [{ type: "text", text: "<summary>" }],
              timestamp: t++,
            },
          ]);
        // Otherwise only the documents change, as on every word of an answer.
        const live =
          next() < 0.2
            ? undefined
            : {
                ...(next() < 0.6 ? { run: { taskId: 1, inputs: [] } } : {}),
                tools: calls
                  .filter(() => next() < 0.3)
                  .map((callId) => ({
                    callId,
                    name: "bash",
                    status: pick(["running", "pending", "done"]),
                    taskId: 7,
                    ...(next() < 0.5 ? { output: `live ${step}` } : {}),
                    ...(next() < 0.3 ? { details: { step } } : {}),
                  })),
                ...(next() < 0.5
                  ? {
                      generation: {
                        message: {
                          role: "assistant",
                          content: [
                            { type: "text", text: "w".repeat(step) },
                            ...(next() < 0.3
                              ? [
                                  {
                                    type: "toolCall",
                                    id: pick([...calls, "new"]),
                                    name: "bash",
                                    arguments: {},
                                  },
                                ]
                              : []),
                          ],
                          provider: "p",
                          model: "m",
                          timestamp: t,
                        },
                      },
                    }
                  : {}),
              };
        const view = {
          conversation: {},
          entries,
          docs: live === undefined ? {} : { "pi.live": live },
        } as unknown as ConversationView;
        const started = new Map(
          calls.filter(() => next() < 0.3).map((c) => [c, 42] as const),
        );
        const expected = projectChat(view, rows, started);
        const state = project(view, started);
        expect(state).toEqual(expected);
        told.push({ state, copy: JSON.stringify(state) });
        frames++;
      }
      for (const { state, copy } of told)
        expect(JSON.stringify(state)).toBe(copy);
    }
    expect(frames).toBe(60 * 80);
  });

  it("hands back the same message while it has not changed", () => {
    const entries = [
      {
        id: 1,
        conversationId: "c",
        kind: "pi.user",
        model: [
          {
            role: "user",
            content: [{ type: "text", text: "Go" }],
            timestamp: 1,
          },
        ],
      },
      {
        id: 2,
        conversationId: "c",
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: [{ type: "text", text: "Done" }],
            provider: "p",
            model: "m",
            stopReason: "stop",
            timestamp: 2,
          },
        ],
      },
    ] as unknown as EntryRecord[];
    const frame = (text: string) =>
      ({
        conversation: {},
        entries,
        docs: {
          "pi.live": {
            run: { taskId: 1, inputs: [] },
            tools: [],
            generation: {
              message: {
                role: "assistant",
                content: [{ type: "text", text }],
                provider: "p",
                model: "m",
                timestamp: 3,
              },
            },
          },
        },
      }) as unknown as ConversationView;
    const project = chatProjector();
    const first = project(frame("Wor"));
    const second = project(frame("Words"));
    expect(second.messages[0]).toBe(first.messages[0]);
    expect(second.messages[1]).toBe(first.messages[1]);
    expect(second.messages[2]).not.toBe(first.messages[2]);
    expect(second).toEqual(projectChat(frame("Words")));
  });

  it("reads only what was appended, and copies what a result or a stop changes", () => {
    const user = (id: number, text: string) => ({
      id,
      conversationId: "c",
      kind: "pi.user",
      model: [
        { role: "user", content: [{ type: "text", text }], timestamp: id },
      ],
    });
    const calling = (id: number, call: string) => ({
      id,
      conversationId: "c",
      kind: "pi.assistant",
      model: [
        {
          role: "assistant",
          content: [
            { type: "toolCall", id: call, name: "bash", arguments: {} },
          ],
          provider: "p",
          model: "m",
          stopReason: "toolUse",
          timestamp: id,
        },
      ],
    });
    const result = (id: number, call: string) => ({
      id,
      conversationId: "c",
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult",
          toolCallId: call,
          toolName: "bash",
          content: [{ type: "text", text: "out" }],
          isError: false,
          timestamp: id,
        },
      ],
    });
    const view = (entries: unknown[]) =>
      ({ conversation: {}, entries, docs: {} }) as unknown as ConversationView;
    let entries: unknown[] = [
      user(1, "a"),
      calling(2, "x"),
      result(3, "x"),
      user(4, "b"),
    ];
    const project = chatProjector();
    const first = project(view(entries));
    entries = [...entries, calling(5, "y")];
    const second = project(view(entries));
    expect(second.messages.slice(0, 3)).toEqual(first.messages);
    for (let index = 0; index < 3; index++)
      expect(second.messages[index]).toBe(first.messages[index]);
    const told = JSON.stringify(second);
    entries = [
      ...entries,
      result(6, "y"),
      { id: 7, conversationId: "c", kind: STOP_ENTRY, data: { at: 9 } },
    ];
    entries = [...entries, user(8, "c")];
    const third = project(view(entries));
    expect(third).toEqual(projectChat(view(entries)));
    for (let index = 0; index < 3; index++)
      expect(third.messages[index]).toBe(first.messages[index]);
    expect(third.messages[3]).not.toBe(second.messages[3]);
    expect(JSON.stringify(second)).toBe(told);
    // A window that lost its oldest entries is read afresh.
    entries = entries.slice(3);
    expect(project(view(entries))).toEqual(projectChat(view(entries)));
    // A head marker moves where the transcript starts: read afresh too.
    entries = [
      ...entries,
      {
        id: 9,
        conversationId: "c",
        kind: "pi.compaction",
        head: 8,
        model: [
          {
            role: "user",
            content: [{ type: "text", text: "<summary>" }],
            timestamp: 9,
          },
        ],
      },
    ];
    const active = () => ({
      ...view(entries),
      entries: activeEntries(entries as EntryRecord[]),
    });
    expect(project(view(entries))).toEqual(projectChat(active()));
    entries = [...entries, user(10, "d")];
    expect(project(view(entries))).toEqual(projectChat(active()));
    expect(
      project(view(entries)).messages.map((message) => message.id),
    ).toEqual(["9", "8", "10"]);
  });
});
