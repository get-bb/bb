import { afterEach, describe, expect, it } from "vitest";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";
import type { ApproveCall } from "./gateway.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const THREAD: Principal = {
  tokenId: "thread:thr_1",
  threadId: "thr_1",
  projectId: "proj_1",
  hostId: null,
};

function approver(answer: string | null) {
  const asked: Parameters<ApproveCall>[0][] = [];
  const approveCall: ApproveCall = (input) => {
    asked.push(input);
    return Promise.resolve(answer);
  };
  return { asked, approveCall };
}

describe("asking before a tool call", () => {
  it.each(["modern", "legacy"] as const)(
    "asks before a %s client's call in a thread, and refuses it with the reason when not approved",
    async (era) => {
      const refused = approver("The person declined the call.");
      rig = createTestRig({
        servers: { docs: "modern" },
        gateway: { approveCall: refused.approveCall },
      });
      const client = await rig.connect({
        era,
        view: { kind: "aggregate" },
        principal: THREAD,
      });
      const result = await client.callTool({
        name: "docs__echo",
        arguments: { text: "hi" },
      });
      expect(result).toMatchObject({ isError: true });
      expect(firstText(result)).toBe("The person declined the call.");
      expect(refused.asked).toMatchObject([
        {
          threadId: "thr_1",
          connection: { slug: "docs", name: "docs server" },
          tool: "echo",
          definition: { name: "echo", description: "Echo text back." },
          arguments: { text: "hi" },
        },
      ]);
    },
  );

  it("lets an approved call through, in the aggregate and the one-connection view", async () => {
    const approved = approver(null);
    rig = createTestRig({
      servers: { docs: "legacy" },
      gateway: { approveCall: approved.approveCall },
    });
    for (const view of [
      { kind: "aggregate" as const },
      { kind: "connection" as const, slug: "docs" },
    ]) {
      const client = await rig.connect({
        era: "modern",
        view,
        principal: THREAD,
      });
      const result = await client.callTool({
        name: view.kind === "aggregate" ? "docs__echo" : "echo",
        arguments: { text: view.kind },
      });
      expect(firstText(result)).toBe(`echo(legacy): ${view.kind}`);
    }
    expect(approved.asked.map((entry) => entry.tool)).toEqual(["echo", "echo"]);
  });

  it("does not ask a caller with no thread", async () => {
    const approved = approver("never");
    rig = createTestRig({
      servers: { docs: "modern" },
      gateway: { approveCall: approved.approveCall },
    });
    const client = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
      principal: ANONYMOUS,
    });
    const result = await client.callTool({
      name: "docs__echo",
      arguments: { text: "person" },
    });
    expect(firstText(result)).toBe("echo(modern): person");
    expect(approved.asked).toEqual([]);
  });

  it("asks once for a call that comes back with the answer to a server's question", async () => {
    const approved = approver(null);
    rig = createTestRig({
      servers: { docs: "modern" },
      gateway: { approveCall: approved.approveCall },
    });
    const client = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
      principal: THREAD,
      answer: () => ({ action: "accept", content: { color: "teal" } }),
    });
    const result = await client.callTool({
      name: "docs__ask_color",
      arguments: {},
    });
    expect(firstText(result)).toBe("colour(modern): teal");
    expect(approved.asked).toHaveLength(1);
  });

  it("gives an agent tool the refusal as its result, not as an error", async () => {
    const refused = approver("The person declined the call.");
    rig = createTestRig({
      servers: { docs: "modern" },
      gateway: { approveCall: refused.approveCall },
    });
    const result = await rig.gateway.callTool({
      name: "docs__echo",
      arguments: { text: "hi" },
      principal: THREAD,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      content: [{ type: "text", text: "The person declined the call." }],
    });
  });
  it("still asks when a first call brings input responses without a request state", async () => {
    const refused = approver("The person declined the call.");
    rig = createTestRig({
      servers: { docs: "modern" },
      gateway: { approveCall: refused.approveCall },
    });
    const reply = await modernRequest(rig.gateway, {
      view: { kind: "connection", slug: "docs" },
      principal: THREAD,
      method: "tools/call",
      params: {
        name: "ask_color",
        arguments: {},
        inputResponses: {
          color: { action: "accept", content: { color: "red" } },
        },
      },
    });
    expect(JSON.stringify(reply.result)).toContain(
      "The person declined the call.",
    );
    expect(refused.asked).toHaveLength(1);
    expect(
      rig.servers.docs?.received.filter(
        (request) => request.rpcMethod === "tools/call",
      ),
    ).toEqual([]);
  });
});
