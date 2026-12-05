// A request's answer as the gateway call that makes it (planAnswer). The cases were held equal to
// the former front's planCommand for the same commands when the snapshot was taken.
import type { PendingRequest } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import { planAnswer, type RequestAnswer } from "../src/requests.ts";

const THREAD = "thr_1";
const request = (
  id: string,
  kind: string,
  at: number,
  extra: Partial<PendingRequest> = {},
): PendingRequest => ({
  id,
  plugin: "core",
  kind,
  title: "Run a command?",
  answer: "approvals.answer",
  createdAt: at,
  actions: [
    { id: "allow", label: "Allow", tone: "primary" },
    { id: "deny", label: "Deny", tone: "danger" },
  ],
  ...extra,
});

const requests: Record<string, PendingRequest> = {
  approval: request("r1", "approval", 0),
  approvalSession: request("r1", "approval", 0, {
    actions: [
      { id: "allow", label: "Allow once" },
      { id: "session", label: "Allow for this session" },
      { id: "always", label: "Always allow" },
      { id: "deny", label: "Deny", tone: "danger" },
    ],
  }),
  approvalNotNow: request("r1", "approval", 0, {
    actions: [
      { id: "install", label: "Install", tone: "primary" },
      { id: "later", label: "Not now" },
    ],
  }),
  approvalCancel: request("r1", "approval", 0, {
    actions: [
      { id: "ok", label: "OK" },
      { id: "cancel", label: "Cancel" },
      { id: "no", label: "No" },
    ],
  }),
  question: request("r1", "question", 0, {
    plugin: "ask",
    answer: "ask.answer",
    actions: [
      { id: "1", label: "Blue" },
      { id: "2", label: "Green" },
      { id: "skip", label: "Skip" },
    ],
  }),
  questionOther: request("r1", "question", 0, {
    plugin: "ask",
    answer: "ask.answer",
    data: { allowOther: true },
    actions: [
      { id: "1", label: "Blue" },
      { id: "2", label: "Green" },
    ],
  }),
  questionSkipOnly: request("r1", "question", 0, {
    plugin: "ask",
    answer: "ask.answer",
    actions: [
      { id: "ok", label: "OK" },
      { id: "skip", label: "Skip" },
    ],
  }),
  questionFree: request("r1", "question", 0, {
    plugin: "ask",
    answer: "ask.answer",
    actions: [],
  }),
  credentials: request("r1", "credentials", 0, {
    plugin: "credentials",
    answer: "credentials.answer",
    data: {
      items: [
        { id: "c1", name: "NPM_TOKEN", scope: "personal", kind: "variable" },
        {
          id: "c2",
          name: "GH",
          scope: "workspace",
          kind: "file",
          label: "deploy",
        },
      ],
    },
    actions: [
      { id: "allow", label: "Allow" },
      { id: "deny", label: "Deny" },
    ],
  }),
  credentialOne: request("r1", "credentials", 0, {
    plugin: "credentials",
    answer: "credentials.answer",
    data: { items: [{ id: "c1", name: "NPM_TOKEN" }] },
  }),
  subthread: request("r1", "approval", 0, {
    threadId: "thr_child",
    from: "Checker",
  }),
  unanswerable: request("r1", "approval", 0, { answer: undefined }),
};

const answers: Record<string, { own: RequestAnswer }> = {};
for (const decision of [
  "accept",
  "acceptForSession",
  "acceptAlways",
  "decline",
  "cancel",
] as const) {
  answers[`decision ${decision}`] = { own: { decision } };
}
for (const [name, given] of Object.entries({
  "id 1": { answer: "1" },
  "label Green": { answer: "Green" },
  "label padded": { answer: " Blue " },
  "own words": { answer: "Purple please" },
  "blank words": { answer: "   " },
  "padded words": { answer: "  Purple please  " },
  list: { answer: ["2", "1"] },
  "object value": { answer: { value: "2" } },
  "object label": { q: { label: "Blue" } },
  "by question id": { q1: "1" },
  "credential names": { answer: ["NPM_TOKEN", "GH"] },
  "credential id": { answer: ["c2"] },
  "credential none": { answer: ["nope"] },
  empty: {},
  number: { answer: 3 },
})) {
  answers[name] = { own: { answers: given } };
}
answers.dismiss = { own: { dismiss: true } };

describe("a request's answer", () => {
  it("is the call the request says, with the action, words or credentials picked", () => {
    const rows: string[] = [];
    for (const [requestName, pending] of Object.entries(requests)) {
      for (const [answerName, { own }] of Object.entries(answers)) {
        rows.push(
          `${requestName} / ${answerName}: ${JSON.stringify(planAnswer(THREAD, pending, own))}`,
        );
      }
    }
    rows.push(
      `gone: ${JSON.stringify(planAnswer(THREAD, undefined, { decision: "accept" }))}`,
    );
    expect(rows).toMatchSnapshot();
  });
});
