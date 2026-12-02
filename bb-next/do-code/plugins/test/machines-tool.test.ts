import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ConnectorTraits, fromProvider, type Ruled, rules } from "../machines/connector.ts";
import type { MachineKind } from "../machines/contract.ts";
import { pairedConnector } from "../machines/pairing.ts";
import { DIRECT_SANDBOX, LINKED_SANDBOX, OWN_COMPUTER } from "../machines/providers.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

describe("the rules about machines", () => {
  const sandbox: Ruled = { traits: LINKED_SANDBOX, owner: "thread:t1" };
  const laptop: Ruled = { traits: OWN_COMPUTER, owner: "user:sawyer" };
  const shared: Ruled = { traits: DIRECT_SANDBOX, owner: "workspace" };

  it("pick a blank machine the app made, or one of the workspace's, when a call names none", () => {
    expect(rules.pickedUnnamed(sandbox)).toBe(true);
    expect(rules.pickedUnnamed(shared)).toBe(true);
    // A server somebody enrolled for the workspace has nobody's own things on it.
    const enrolledBlank: ConnectorTraits = { ...OWN_COMPUTER, state: "blank" };
    expect(rules.pickedUnnamed({ traits: enrolledBlank, owner: "workspace" })).toBe(true);
    expect(rules.pickedUnnamed({ traits: enrolledBlank, owner: "user:sawyer" })).toBe(false);
  });

  it("never pick a machine with someone's things on it, whoever it belongs to", () => {
    expect(rules.pickedUnnamed(laptop)).toBe(false);
    expect(rules.neverByDefault(laptop)).toBe(true);
    expect(rules.pickedUnnamed({ traits: OWN_COMPUTER, owner: "workspace" })).toBe(false);
    // A sandbox somebody has been living in is no different for having come from an API.
    const livedIn: ConnectorTraits = { ...LINKED_SANDBOX, state: "lived-in" };
    expect(rules.pickedUnnamed({ traits: livedIn, owner: "workspace" })).toBe(false);
    expect(rules.checkedEveryUse({ traits: livedIn, owner: "workspace" })).toBe(true);
  });

  it("end with its thread only what the app manages and the thread owns", () => {
    expect(rules.endsWithThread(sandbox, "t1")).toBe(true);
    expect(rules.endsWithThread(sandbox, "t2")).toBe(false);
    expect(rules.endsWithThread({ traits: LINKED_SANDBOX, owner: "workspace" }, "t1")).toBe(false);
    expect(rules.endsWithThread({ traits: OWN_COMPUTER, owner: "thread:t1" }, "t1")).toBe(false);
  });

  it("start a thread a sandbox only from a connector whose machines are blank and dial in", () => {
    expect(rules.startedForAThread(LINKED_SANDBOX)).toBe(true);
    expect(rules.startedForAThread(DIRECT_SANDBOX)).toBe(false);
    expect(rules.startedForAThread(OWN_COMPUTER)).toBe(false);
    expect(rules.agentMayAdd(OWN_COMPUTER)).toBe(false);
    expect(rules.switchable(LINKED_SANDBOX)).toBe(true);
    expect(rules.switchable(OWN_COMPUTER)).toBe(false);
  });

  it("tell the agent to clone on a blank machine and to look first on a lived-in one", () => {
    expect(rules.advice(LINKED_SANDBOX)).toContain("clone what you need and work in the clone");
    expect(rules.advice(OWN_COMPUTER)).toContain("look before you touch, and consider a worktree");
    expect(rules.inWords(OWN_COMPUTER)).toBe(
      "added by a person, online when its owner has it on, has someone's things on it, reached through its daemon",
    );
  });

  it("ask a person only about a machine a person enrolled and owns", () => {
    expect(rules.hasAPersonToAsk(laptop)).toBe(true);
    expect(rules.hasAPersonToAsk(sandbox)).toBe(false);
    expect(rules.hasAPersonToAsk({ traits: OWN_COMPUTER, owner: "workspace" })).toBe(false);
    expect(pairedConnector.traits).toEqual(OWN_COMPUTER);
  });

  it("take a kind described the older way as a sandbox the app drives through its provider", () => {
    const connector = fromProvider({
      kind: "old",
      label: "Old",
      description: "",
      realPrograms: true,
      shared: false,
      create: () => undefined,
    });
    expect(connector).toMatchObject({ id: "old", traits: DIRECT_SANDBOX, perThread: true });
  });
});

describe("the machines tool, where the deployment starts no sandboxes", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment();
  });
  afterAll(() => bb.close());

  it("lists the thread's own shell with its traits in words", async () => {
    const thread = await newThread(bb);
    const listed = await callTool(bb, thread.id, "machines", { action: "list" });
    expect(listed.call.output).toContain(
      "- shell (Built-in shell): made on demand, started and stopped by the app, starts empty, reached through its provider. This thread's own.",
    );
  });

  it("says there is no connector to add a sandbox with, and leaves the shell in use", async () => {
    const thread = await newThread(bb);
    const added = await callTool(bb, thread.id, "machines", { action: "add" });
    expect(added.call.output).toContain("no connector that starts a sandbox on demand");
    const ran = await callTool(bb, thread.id, "bash", { command: "echo still-here" });
    expect(ran.call.output).toContain("still-here");
    const used = await callTool(bb, thread.id, "machines", { action: "use", name: "shell" });
    expect(used.call.output).toContain("Calls now run on shell");
  });

  it("asks a person before a machine is added to the workspace to keep", async () => {
    const thread = await newThread(bb);
    const kept = await callTool(bb, thread.id, "machines", { action: "add", keep: "workspace" });
    expect(kept.call.status).toBe("error");
    expect(kept.call.output).toContain("needs a person's approval first");
    expect(kept.state.requests[0]).toMatchObject({ plugin: "approvals" });
    // A sandbox of the thread's own is the agent's to start: that call is not held.
    const own = await callTool(bb, thread.id, "machines", { action: "add", keep: "thread" });
    expect(own.call.output).not.toContain("approval");
  });

  it("puts each connector on offer with its traits", async () => {
    const { kinds } = await bb.api<{ kinds: MachineKind[] }>(
      "sawyer",
      "GET",
      "/api/v1/machines/kinds",
    );
    expect(kinds).toContainEqual(
      expect.objectContaining({ id: "just-bash", traits: DIRECT_SANDBOX }),
    );
    // A sandbox that isolates nothing is offered only where the deployment names it.
    expect(kinds.map((kind) => kind.id)).not.toContain("process");
    expect(kinds.map((kind) => kind.id)).not.toContain("daytona-link");
  });
});

describe("a preview, where the deployment has no host for previews", () => {
  let bb: Bb;
  let threadId: string;
  const UNAVAILABLE = /^Previews are not available on this deployment/;
  beforeAll(async () => {
    // Reached at an address that is not this computer, with no DOCODE_PREVIEW_HOST.
    bb = await deployment({ DOCODE_BASE_URL: "https://code.example.com" });
    threadId = (await newThread(bb)).id;
  });
  afterAll(() => bb.close());

  it("is not tracked: the agent is told that previews are not available here", async () => {
    const { call, state } = await callTool(bb, threadId, "machines", {
      action: "preview",
      port: 8000,
    });
    expect(call.status).toBe("done");
    expect(String(call.output)).toMatch(UNAVAILABLE);
    expect(String(call.output)).toContain("Nothing was put on this thread's list");
    expect(String(call.output)).not.toContain("at an address of its own");
    expect(state.resources.filter((one) => one.kind === "preview")).toEqual([]);
  });

  it("is refused in the same words when a person's app asks to open one", async () => {
    await expect(
      bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/previews`, { port: 8000 }),
    ).rejects.toThrow(/answered 503: .*Previews are not available on this deployment/);
    // None is open, and asking which are is no failure.
    expect(await bb.api("sawyer", "GET", `/api/v1/threads/${threadId}/previews`)).toEqual({
      previews: [],
    });
  });
});
