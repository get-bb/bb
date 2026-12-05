// agents: what the open thread's view reads of the thread beyond its timeline, from its own state
// (threadOpen.ts, @bb-box/agents-client's heard.ts and beside.ts): the person's latest message and how
// many messages there are, the attempts of its runs, the marks of what is beside it, and the row
// it is drawn with while the sidebar does not list it. The snapshots are what the view read of
// Agents' projection (`projectThread`, kept by the page as `shareProjection` kept it), taken
// while that was still made; it was deleted with step 2.3.
import { besideOf } from "@bb-box/agents-client/beside";
import {
  heardMessagesOf,
  keepHeardOrder,
  latestUserMessageOf,
} from "@bb-box/agents-client/heard";
import {
  aliasOf,
  createIdAliases,
  threadRunsOfAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  PendingRequest,
  QueuedInput,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import {
  threadAttemptsOf,
  threadBesideOf,
  unlistedThreadOf,
  unlistedThreadShellOf,
} from "./threadOpen";
import { threadWorkOfChat } from "./threadStatus";

const T0 = Date.UTC(2026, 10, 10);
const at = (seconds: number) => T0 + seconds * 1_000;
const user = (
  id: string,
  s: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: `said ${id}` }],
  status: "done",
  createdAt: at(s),
  ...extra,
});
const reply = (
  id: string,
  s: number,
  status: ChatMessage["status"] = "done",
  parts: ChatMessage["parts"] = [{ type: "text", text: "ok" }],
): ChatMessage => ({
  id,
  role: "assistant",
  parts,
  status,
  createdAt: at(s),
  ...(status === "streaming" ? {} : { endedAt: at(s + 1) }),
});
const queued = (
  id: string,
  position: number,
  extra: Partial<QueuedInput> = {},
): QueuedInput => ({
  id,
  mode: "followUp",
  text: `queued ${id}`,
  createdAt: at(50 + position),
  position,
  ...extra,
});
const request = (
  id: string,
  s: number,
  extra: Partial<PendingRequest> = {},
): PendingRequest => ({
  id,
  plugin: "approvals",
  kind: "approval",
  title: `may I ${id}`,
  createdAt: at(s),
  actions: [
    { id: "allow", label: "Allow" },
    { id: "deny", label: "Deny" },
  ],
  ...extra,
});
const stateOf = (
  messages: ChatMessage[],
  queue: QueuedInput[] = [],
  busy = false,
  extra: Partial<ThreadState> = {},
) =>
  ({
    messages,
    busy,
    queued: queue,
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: busy ? "running" : "idle",
    resources: [],
    requests: [],
    plans: [],
    panels: [],
    ...extra,
  }) as unknown as ThreadState;
const SUMMARY = {
  id: "thr_1",
  createdAt: T0,
  updatedAt: at(1),
  model: "echo/echo-1",
  thinking: "medium",
  title: "A thread",
  parentId: null,
  createdBy: "usr_1",
  archivedAt: null,
  pinnedAt: null,
  settledAt: null,
} as never;

const tool = (id: string, s: number, end?: number) =>
  ({
    type: "tool",
    toolCallId: id,
    name: "bash",
    args: { command: "ls" },
    status: end === undefined ? "running" : "done",
    startedAt: at(s),
    ...(end === undefined ? {} : { endedAt: at(end), result: "ok" }),
  }) as unknown as ChatMessage["parts"][number];

/** A page that follows a thread: each moment of it heard, as `createThreadViews` does. */
function follow(summary = SUMMARY) {
  const aliases = createIdAliases();
  let heard: ReturnType<typeof keepHeardOrder> | undefined;
  return (state: ThreadState) => {
    const runs = threadRunsOfAliases(state, summary, aliases);
    heard = keepHeardOrder(
      heard,
      heardMessagesOf(state, runs, {
        createdAt: (summary as { createdAt: number }).createdAt,
        idOf: (id) => aliasOf(aliases, id),
      }),
    );
    return { heard, runs, idOf: (id: string) => aliasOf(aliases, id) };
  };
}

/** A thread's moments, one after the other, as a page that has it open hears them. */
const MOMENTS: ThreadState[] = [
  stateOf([]),
  stateOf([user("u1", 1)], [], true),
  stateOf([user("u1", 1), reply("a1", 2, "streaming")], [], true),
  // Queued during the run: the newest, though the thread lists it before the run's.
  stateOf(
    [user("u1", 1), reply("a1", 2, "streaming")],
    [queued("q1", 0)],
    true,
  ),
  // A steer waiting for the run's next step.
  stateOf(
    [
      user("u1", 1),
      reply("a1", 2, "streaming", [
        { type: "text", text: "ok" },
        tool("c1", 3),
      ]),
    ],
    [queued("q1", 0), queued("s1", 1, { mode: "steer" })],
    true,
  ),
  // The steer taken in, then the queued message delivered.
  stateOf(
    [
      user("u1", 1),
      reply("a1", 2, "done", [{ type: "text", text: "ok" }, tool("c1", 3, 4)]),
      user("s1", 5, { intent: "steer" }),
      reply("a2", 6),
    ],
    [queued("q1", 0)],
    false,
  ),
  stateOf(
    [
      user("u1", 1),
      reply("a1", 2, "done", [{ type: "text", text: "ok" }, tool("c1", 3, 4)]),
      user("s1", 5, { intent: "steer" }),
      reply("a2", 6),
      user("q1", 7),
      reply("a3", 8, "streaming", [{ type: "thinking", text: "hm" }]),
    ],
    [],
    true,
  ),
  // Compacted: what it said before is gone, and the order is the thread's own again.
  stateOf(
    [
      user("q1", 7),
      reply("a3", 8, "done", [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
    ],
    [queued("q2", 0)],
    false,
  ),
  stateOf(
    [user("q1", 7), reply("a3", 8), user("u9", 20), reply("a9", 21, "error")],
    [],
    false,
  ),
  stateOf(
    [
      user("q1", 7),
      reply("a3", 8),
      user("u9", 20),
      reply("a9", 21, "error"),
      user("u10", 30),
    ],
    [],
    true,
  ),
  // A queued message the chat already holds, and a notice's words, which are no message.
  stateOf(
    [
      user("q1", 7),
      reply("a3", 8),
      user("u9", 20),
      reply("a9", 21, "error"),
      user("u10", 30),
      { ...reply("n1", 31), role: "notice" } as ChatMessage,
      reply("a10", 32, "streaming"),
      user("q3", 33, { intent: "steer" }),
    ],
    [queued("q3", 0), queued("q4", 1)],
    true,
  ),
];

describe("heard messages", () => {
  it("say the person's latest message and how many there are, as the projection did", () => {
    const page = follow();
    for (const state of MOMENTS) {
      const { heard } = page(state);
      expect({
        latest: latestUserMessageOf(heard),
        ids: heard.map((one) => one.id),
      }).toMatchSnapshot();
    }
  });

  it("are the ones before where nothing changed", () => {
    const page = follow();
    const first = page(MOMENTS[5]!).heard;
    expect(page(MOMENTS[5]!).heard).toBe(first);
  });
});

describe("threadAttemptsOf", () => {
  it("makes each run's attempt as the projection did, kept where it did not change", () => {
    const page = follow();
    let previous: ReturnType<typeof threadAttemptsOf> = [];
    for (const state of MOMENTS) {
      const { runs } = page(state);
      const own = threadAttemptsOf(runs, previous);
      expect(own).toMatchSnapshot();
      for (const attempt of own) {
        const before = previous.find((one) => one.id === attempt.id);
        if (
          before !== undefined &&
          before.status === attempt.status &&
          before.completedAt?.epochMilliseconds ===
            attempt.completedAt?.epochMilliseconds
        ) {
          expect(attempt).toBe(before);
        }
      }
      previous = own;
    }
    expect(threadAttemptsOf(undefined)).toEqual([]);
  });
});

describe("threadBesideOf", () => {
  it("marks what is beside the thread as the projection did", () => {
    const states = [
      stateOf([]),
      stateOf([], [], false, {
        resources: [
          {
            id: "p1",
            kind: "preview",
            title: "Site",
            data: { url: "https://a.test" },
          },
          {
            id: "w1",
            kind: "worktree",
            title: "repo",
            data: { machine: "m", path: "/w" },
          },
        ] as never,
        panels: [{ id: "panel_1", title: "Notes", updatedAt: at(3) }] as never,
      }),
      stateOf([], [], false, {
        resources: [
          {
            id: "p1",
            kind: "preview",
            title: "Site",
            data: { url: "https://b.test" },
          },
        ] as never,
      }),
    ];
    for (const state of states) {
      expect(threadBesideOf(state)).toMatchSnapshot();
      expect(threadBesideOf(state)).toBe(threadBesideOf(state));
      expect(besideOf(state)).toEqual(threadBesideOf(state));
    }
  });
});

const SHELL_CASES: Array<{
  name: string;
  states: ThreadState[];
  summary?: object;
}> = [
  { name: "the moments of a thread", states: MOMENTS },
  {
    name: "a thread waiting on requests",
    states: [
      stateOf([user("u1", 1), reply("a1", 2)], [], false, {
        requests: [
          request("r1", 2.5, {
            data: { tool: "bash", command: "rm -rf build" },
          }),
          request("q1", 3, {
            plugin: "ask",
            kind: "question",
            title: "Which?",
          }),
        ],
      }),
      stateOf([user("u1", 1), reply("a1", 2)], [], false, {
        requests: [
          request("r1", 2.5, { data: { tool: "bash" } }),
          request("c1", 4, {
            plugin: "credentials",
            kind: "credentials",
            data: {
              items: [
                {
                  id: "npm",
                  name: "NPM_TOKEN",
                  kind: "variable",
                  label: "npm",
                },
                { id: "gh", name: "GH_TOKEN", kind: "variable", label: "gh" },
              ],
            },
          }),
        ],
      }),
      stateOf([user("u1", 1), reply("a1", 2)], [], false, {
        requests: [
          request("r1", 2.5, { data: { name: "read" } }),
          request("s1", 5, {
            plugin: "secrets",
            kind: "secret",
            title: "A key",
          }),
        ],
      }),
      stateOf([user("u1", 1), reply("a1", 2)], [], true, {
        requests: [
          request("r2", 6, {
            threadId: "thr_child",
            from: "helper",
            data: { tool: "edit" },
          }),
        ],
      }),
    ],
  },
  {
    name: "a thread saved in plan mode with a proposed plan, working in a worktree",
    summary: { interactionMode: "plan", archivedAt: at(40), pinnedAt: at(2) },
    states: [
      stateOf(
        [
          user("u1", 1),
          reply("a1", 2, "done", [
            {
              type: "tool",
              toolCallId: "p1",
              name: "plan",
              args: {},
              status: "done",
              startedAt: at(2),
              endedAt: at(9),
            } as never,
          ]),
        ],
        [],
        false,
        {
          plans: [
            {
              id: "plan_1",
              toolCallId: "p1",
              kind: "proposed",
              status: "proposed",
              markdown: "# Do",
            },
          ] as never,
          resources: [
            {
              id: "w1",
              kind: "worktree",
              title: "repo",
              data: { machine: "m", path: "/w", branch: "b", repository: "r" },
            },
          ] as never,
        },
      ),
    ],
  },
];

describe("unlistedThreadShellOf", () => {
  it.each(SHELL_CASES)(
    "draws $name as the projection did",
    ({ states, summary: extra }) => {
      const summary = { ...(SUMMARY as object), ...extra } as never;
      const page = follow(summary);
      for (const state of states) {
        const { heard, runs, idOf } = page(state);
        const chat = { state, summary, runs, idOf };
        const work = threadWorkOfChat(chat);
        // Asserted equal, when this was written, to Agents' presenting of the row as it was made
        // before (`presentThreadShell`), with the thread's own run and runtime.
        const own = unlistedThreadShellOf({
          state,
          summary,
          runs,
          latestUserMessage: latestUserMessageOf(heard),
          latestRun: work.latestRun,
          runtime: work.runtime,
          itemCount: 7,
        });
        expect(own).toMatchSnapshot();
      }
    },
  );
});

describe("unlistedThreadOf", () => {
  const archived = SHELL_CASES.at(-1)!;
  const summary = { ...(SUMMARY as object), ...archived.summary } as never;
  const state = archived.states[0]!;
  const { heard, runs, idOf } = follow(summary)(state);
  const chat = {
    state,
    summary,
    runs,
    idOf,
    latestUserMessage: latestUserMessageOf(heard),
  };
  const work = threadWorkOfChat(chat);

  it("is the row unlistedThreadShellOf makes, with the thread's work", () => {
    expect(unlistedThreadOf(chat, work, 3)).toEqual(
      unlistedThreadShellOf({
        state,
        summary,
        runs,
        latestUserMessage: chat.latestUserMessage,
        latestRun: work.latestRun,
        runtime: work.runtime,
        itemCount: 3,
      }),
    );
  });

  // The open thread's view starts its snooze clock again (a state update while it renders)
  // whenever its row is another: a new row on each render was React error #301.
  it("is the same row for the same moment of the thread and count of rows", () => {
    const first = unlistedThreadOf(chat, work, 3);
    expect(unlistedThreadOf(chat, work, 3)).toBe(first);
    const more = unlistedThreadOf(chat, work, 4);
    expect(more).not.toBe(first);
    expect(more?.itemCount).toBe(4);
    expect(unlistedThreadOf(chat, work, 4)).toBe(more);
    expect(unlistedThreadOf({ ...chat }, work, 4)).not.toBe(more);
  });

  it("is none until the thread's state is held", () => {
    expect(
      unlistedThreadOf(
        {
          state: undefined,
          summary: undefined,
          runs: undefined,
          latestUserMessage: null,
        },
        work,
        0,
      ),
    ).toBeNull();
  });
});
