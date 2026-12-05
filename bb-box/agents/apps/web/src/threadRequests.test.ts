// agents: what a thread waits on a person for, read from its own state (threadRequests.ts). Each
// case's snapshot is what the composer read from Agents' projection (`projectThread`'s runtime
// requests and their turn items, as its client joined them), taken while that was still made; it
// was deleted with step 2.3.
import type {
  ChatMessage,
  PendingRequest,
  ThreadState,
} from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import { NO_PENDING_REQUESTS, pendingRequestsOf } from "./threadRequests";

const T0 = Date.UTC(2026, 10, 10);
const at = (seconds: number) => T0 + seconds * 1_000;
const user = (id: string, s: number): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: id }],
  status: "done",
  createdAt: at(s),
});
const reply = (id: string, s: number): ChatMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: "ok" }],
  status: "done",
  createdAt: at(s),
  endedAt: at(s + 1),
});
const stateOf = (requests: PendingRequest[], busy = false) =>
  ({
    messages: [user("u1", 1), reply("a1", 2)],
    busy,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: busy ? "running" : "idle",
    resources: [],
    requests,
    plans: [],
    panels: [],
  }) as unknown as ThreadState;

const request = (
  id: string,
  s: number,
  fields: Partial<PendingRequest>,
): PendingRequest => ({
  id,
  plugin: "approvals",
  kind: "approval",
  title: `Request ${id}`,
  createdAt: at(s),
  ...fields,
});
const approve = [
  { id: "allow", label: "Allow", tone: "primary" as const },
  { id: "deny", label: "Deny", tone: "danger" as const },
];

const CASES: Record<string, PendingRequest[]> = {
  "nothing pending": [],
  "a command to approve": [
    request("r1", 2.5, {
      detail: "rm -rf build",
      data: { tool: "bash", command: "rm -rf build" },
      actions: [...approve, { id: "always", label: "Always allow" }],
    }),
  ],
  "a file change and a read": [
    request("r1", 2.5, {
      data: { subjects: ["tool:files"] },
      actions: approve,
    }),
    request("r2", 2.6, {
      data: { name: "read" },
      actions: approve,
      detail: "  ",
    }),
  ],
  "a plugin's permission, its only no a 'Not now'": [
    request("r1", 2.5, {
      plugin: "plugins",
      kind: "install",
      title: "Install the plugin?",
      actions: [
        { id: "install", label: "Install" },
        { id: "later", label: "Not now" },
      ],
    }),
  ],
  "a request with no actions and a blank title": [
    request("r1", 2.5, { title: " " }),
  ],
  "a question with choices and a skip": [
    request("q1", 2.5, {
      plugin: "ask",
      kind: "question",
      title: "Which colour?",
      detail: "For the header",
      actions: [
        { id: "blue", label: "Blue" },
        { id: "red", label: "" },
        { id: "skip", label: "Skip" },
      ],
    }),
  ],
  "a question that takes its own words": [
    request("q1", 2.5, {
      plugin: "ask",
      kind: "question",
      title: "Which colour?",
      actions: [{ id: "blue", label: "Blue" }],
      data: { allowOther: true },
    }),
  ],
  "a question with no choices": [
    request("q1", 2.5, { plugin: "ask", kind: "question", title: "" }),
  ],
  "one stored credential": [
    request("c1", 2.5, {
      plugin: "credentials",
      kind: "credentials",
      title: "Use your npm token?",
      data: { items: [{ id: "npm", name: "NPM_TOKEN", kind: "variable" }] },
      actions: [
        { id: "allow", label: "Use it" },
        { id: "deny", label: "Don't" },
      ],
    }),
  ],
  "several stored credentials": [
    request("c1", 2.5, {
      plugin: "credentials",
      kind: "credentials",
      title: "Use these?",
      detail: "For the deploy",
      data: {
        items: [
          { id: "npm", name: "NPM_TOKEN", kind: "variable", label: "npm" },
          { id: "kube", name: "", kind: "file", scope: "workspace" },
        ],
      },
      actions: approve,
    }),
  ],
  "a request for secrets, which its card answers": [
    request("s1", 2.5, {
      plugin: "secrets",
      kind: "secret",
      title: "API key",
      data: { fields: [{ name: "API_KEY" }] },
    }),
    request("r1", 2.6, { actions: approve }),
  ],
  "a sub-thread's requests": [
    request("r1", 2.5, {
      actions: approve,
      threadId: "thr_child",
      from: "Researcher",
    }),
    request("q1", 2.6, {
      plugin: "ask",
      kind: "question",
      title: "Go on?",
      detail: "It is late",
      threadId: "thr_child",
      actions: [{ id: "yes", label: "Yes" }],
    }),
  ],
  "several, out of order and at one time": [
    request("r3", 3.5, { actions: approve }),
    request("r2", 2.5, { actions: approve }),
    request("r1", 2.5, { actions: approve }),
    request("q2", 1.5, { plugin: "ask", kind: "question", title: "Second?" }),
    request("q1", 1.5, { plugin: "ask", kind: "question", title: "First?" }),
  ],
};

describe("pendingRequestsOf", () => {
  for (const [name, requests] of Object.entries(CASES)) {
    for (const busy of [false, true]) {
      it(`says what the projection said: ${name}${busy ? ", during a run" : ""}`, () => {
        expect(pendingRequestsOf(stateOf(requests, busy))).toMatchSnapshot();
      });
    }
  }

  it("gives back the same lists for the same requests, and shared empties", () => {
    const state = stateOf(CASES["a command to approve"]!);
    expect(pendingRequestsOf(state)).toBe(
      pendingRequestsOf({ requests: state.requests }),
    );
    expect(pendingRequestsOf(stateOf([]))).toBe(NO_PENDING_REQUESTS);
    const secretOnly = pendingRequestsOf(
      stateOf(
        CASES["a request for secrets, which its card answers"]!.slice(0, 1),
      ),
    );
    expect(secretOnly).toBe(NO_PENDING_REQUESTS);
    const questions = pendingRequestsOf(
      stateOf(CASES["a question with no choices"]!),
    );
    expect(questions.approvals).toBe(NO_PENDING_REQUESTS.approvals);
  });

  it("says whose a sub-thread's request is", () => {
    const { approvals, userInputs } = pendingRequestsOf(
      stateOf(CASES["a sub-thread's requests"]!),
    );
    expect(approvals[0]?.detail).toBe(
      'Request r1\n\nAsked by the sub-agent "Researcher".',
    );
    expect(userInputs[0]?.questions[0]?.question).toBe(
      'Go on?\n\nIt is late\n\nAsked by the sub-agent "thr_child".',
    );
  });
});
