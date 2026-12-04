import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ConnectorTraits,
  fromProvider,
  type Ruled,
  rules,
} from "../machines/connector.ts";
import type { MachineKind } from "../machines/contract.ts";
import { DIRECT_SANDBOX, HELD_COMPUTER } from "../machines/providers.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

describe("the rules about machines", () => {
  const sandbox: Ruled = { traits: DIRECT_SANDBOX, owner: "thread:t1" };
  const laptop: Ruled = { traits: HELD_COMPUTER, owner: "user:‹MBP_SSH_USER›" };
  const shared: Ruled = { traits: DIRECT_SANDBOX, owner: "workspace" };

  it("pick a blank machine the app made, or one of the workspace's, when a call names none", () => {
    expect(rules.pickedUnnamed(sandbox)).toBe(true);
    expect(rules.pickedUnnamed(shared)).toBe(true);
    // A server somebody enrolled for the workspace has nobody's own things on it.
    const enrolledBlank: ConnectorTraits = { ...HELD_COMPUTER, state: "blank" };
    expect(
      rules.pickedUnnamed({ traits: enrolledBlank, owner: "workspace" }),
    ).toBe(true);
    expect(
      rules.pickedUnnamed({
        traits: enrolledBlank,
        owner: "user:‹MBP_SSH_USER›",
      }),
    ).toBe(false);
  });

  it("never pick a machine with someone's things on it, whoever it belongs to", () => {
    expect(rules.pickedUnnamed(laptop)).toBe(false);
    expect(rules.neverByDefault(laptop)).toBe(true);
    expect(
      rules.pickedUnnamed({ traits: HELD_COMPUTER, owner: "workspace" }),
    ).toBe(false);
    const livedIn: ConnectorTraits = { ...DIRECT_SANDBOX, state: "lived-in" };
    expect(rules.pickedUnnamed({ traits: livedIn, owner: "workspace" })).toBe(
      false,
    );
    expect(rules.checkedEveryUse({ traits: livedIn, owner: "workspace" })).toBe(
      true,
    );
  });

  it("end with its thread only what the app manages and the thread owns", () => {
    expect(rules.endsWithThread(sandbox, "t1")).toBe(true);
    expect(rules.endsWithThread(sandbox, "t2")).toBe(false);
    expect(rules.endsWithThread(shared, "t1")).toBe(false);
    expect(
      rules.endsWithThread({ traits: HELD_COMPUTER, owner: "thread:t1" }, "t1"),
    ).toBe(false);
  });

  it("tell the agent to clone on a blank machine and to look first on a lived-in one", () => {
    expect(rules.advice(DIRECT_SANDBOX)).toContain(
      "clone what you need and work in the clone",
    );
    expect(rules.advice(HELD_COMPUTER)).toContain(
      "look before you touch, and consider a worktree",
    );
    expect(rules.inWords(HELD_COMPUTER)).toBe(
      "added by a person, online when its owner has it on, has someone's things on it",
    );
  });

  it("ask a person only about a machine a person enrolled and owns", () => {
    expect(rules.hasAPersonToAsk(laptop)).toBe(true);
    expect(rules.hasAPersonToAsk(sandbox)).toBe(false);
    expect(
      rules.hasAPersonToAsk({ traits: HELD_COMPUTER, owner: "workspace" }),
    ).toBe(false);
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
    expect(connector).toMatchObject({
      id: "old",
      traits: DIRECT_SANDBOX,
      perThread: true,
    });
  });
});

describe("the machines tool", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment();
  });
  afterAll(() => bb.close());

  it("lists the thread's machine with its traits in words", async () => {
    const thread = await newThread(bb);
    const listed = await callTool(bb, thread.id, "machines", {
      action: "list",
    });
    expect(listed.call.output).toContain(
      "- machine (A computer): made on demand, started and stopped by the app, starts empty.",
    );
  });

  it("puts each connector on offer with its traits", async () => {
    const { kinds } = await bb.api<{ kinds: MachineKind[] }>(
      "sawyer",
      "GET",
      "/api/v1/machines/kinds",
    );
    expect(kinds).toContainEqual(
      expect.objectContaining({ id: "stand-in", traits: DIRECT_SANDBOX }),
    );
  });
});
