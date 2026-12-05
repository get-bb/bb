// agents: a sub-thread whose task is a workflow's script opens with it (threadWorkflowOpening.ts).
import { threadRunsOf } from "@bb-box/agents-client/runs";
import type { ChatMessage, ThreadState } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import type { Subthread } from "./threadSubthreads";
import {
  workflowOpeningOf,
  workflowOpeningParentId,
} from "./threadWorkflowOpening";

const SCRIPT =
  "// a workflow\n/* two agents */\nexport const meta = { name: 'repo-check' }\nagent('x')";

const user = (
  id: string,
  text: string,
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text }],
  status: "done",
  createdAt: 1_000,
  ...extra,
});
const stateOf = (messages: ChatMessage[], extra: Partial<ThreadState> = {}) =>
  ({
    messages,
    busy: false,
    queued: [],
    requests: [],
    ...extra,
  }) as unknown as ThreadState;
const child = { id: "thr_child", parentId: "thr_parent" };
const started = [
  {
    childThreadId: "thr_child",
    title: "Check the repo",
  } as unknown as Subthread,
];

function openingOf(
  state: ThreadState,
  summary: { id: string; parentId: string | null } = child,
  parent: ReadonlyArray<Subthread> = started,
) {
  const runs = threadRunsOf(state, { createdAt: 0 });
  return {
    parentId: workflowOpeningParentId(summary, state, runs),
    opening: workflowOpeningOf(summary, state, runs, parent),
  };
}

describe("workflowOpeningOf", () => {
  it("opens a sub-thread whose first message is a workflow's script, titled by its parent", () => {
    const state = stateOf([
      user("u1", SCRIPT, {
        parts: [
          { type: "text", text: SCRIPT },
          { type: "text", text: "more" },
        ],
      }),
    ]);
    expect(openingOf(state)).toEqual({
      parentId: "thr_parent",
      opening: {
        messageId: "u1",
        script: `${SCRIPT}\n\nmore`,
        title: "Check the repo",
      },
    });
    expect(openingOf(state, child, []).opening?.title).toBeNull();
  });

  it("leaves an ordinary sub-thread, and a thread nobody started, alone", () => {
    expect(openingOf(stateOf([user("u1", "count the files")]))).toEqual({
      parentId: null,
      opening: null,
    });
    expect(
      openingOf(stateOf([user("u1", SCRIPT)]), {
        id: "thr_child",
        parentId: null,
      }),
    ).toEqual({
      parentId: null,
      opening: null,
    });
    expect(openingOf(stateOf([]))).toEqual({ parentId: null, opening: null });
  });

  it("reads the first message the timeline says: one waiting in the queue first", () => {
    const state = stateOf([], {
      queued: [{ id: "q1", mode: "followUp", text: SCRIPT, createdAt: 2_000 }],
    } as never);
    expect(openingOf(state).opening).toEqual({
      messageId: "q1",
      script: SCRIPT,
      title: "Check the repo",
    });
    const behind = stateOf([user("u1", SCRIPT)], {
      queued: [{ id: "q1", mode: "followUp", text: "later", createdAt: 2_000 }],
    } as never);
    expect(openingOf(behind).opening).toBeNull();
  });
});
