// agents: a skill for the whole workspace is offered to the server's owner to approve, and to
// a member only to decline.
import type { Session } from "@bb-box/app-kit/frontend";
import type { PendingRequest, ThreadState } from "@bb-box/agents-protocol";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { frame, setFrameForTests } from "./frame";
import { pendingRequestsOf } from "./threadRequests";

const skill: PendingRequest = {
  id: "r1",
  plugin: "skills",
  kind: "skill-approval",
  title: 'Make "deploy" a skill of the workspace?',
  actions: [
    { id: "approve", label: "Approve", tone: "primary" },
    { id: "decline", label: "Decline" },
  ],
  answer: "skills.answer",
  createdAt: 1,
};
const offered = () =>
  pendingRequestsOf({
    requests: [skill],
  } as unknown as ThreadState).approvals[0]?.options?.map(
    (option) => option.label,
  );

describe("a skill asked for the workspace", () => {
  const owners = frame();
  afterEach(() => setFrameForTests(owners));

  it("is the owner's to approve or decline", () => {
    expect(offered()).toEqual(["Approve", "Decline"]);
  });

  it("is a member's only to decline", () => {
    setFrameForTests({
      ...owners,
      me: { ...owners.me, role: "member" },
    } as Session);
    expect(offered()).toEqual(["Decline"]);
  });
});
