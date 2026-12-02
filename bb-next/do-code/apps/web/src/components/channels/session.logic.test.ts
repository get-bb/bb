import type { ModelCatalog } from "@do-code/client/appSettings";
import type { ChannelMessage, ChannelSession, Mentionable, ThreadPause } from "@do-code/protocol";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  agentMessageId,
  foldWork,
  modelsFor,
  modelWords,
  pausedLine,
  payerWords,
  placeLabelOf,
  replyKeyOf,
  sessionStatusOf,
  START_GRACE_MS,
  startFailureOf,
  takeoverChoice,
  withAgent,
} from "./session.logic";

const work = (id: string, over: Partial<WorkLogEntry> = {}): TimelineEntry => ({
  id,
  kind: "work",
  createdAt: "2026-11-14T10:00:00.000Z",
  entry: { id, createdAt: "2026-11-14T10:00:00.000Z", label: id, tone: "tool", ...over },
});
const said = (id: string, role: "user" | "assistant", text = "words"): TimelineEntry => ({
  id,
  kind: "message",
  createdAt: "2026-11-14T10:00:00.000Z",
  message: {
    id,
    role,
    text,
    createdAt: "2026-11-14T10:00:00.000Z",
    streaming: false,
  } as never,
});
const ids = (entries: readonly WorkLogEntry[] | undefined) => entries?.map((one) => one.id);
const card = (
  id: string,
  type: "secret_request" | "subagent" | "handoff",
  attempt?: "superseded",
): TimelineEntry => ({
  id,
  kind: "event",
  createdAt: "2026-11-14T10:00:00.000Z",
  projectedItem: { item: { id, type } } as never,
  ...(attempt === undefined ? {} : { attempt: { status: attempt } as never }),
});
const cardIds = (entries: readonly { id: string }[] | undefined) => entries?.map((one) => one.id);

describe("the id of an agent's reply in the place", () => {
  it("is the server's: a digest of the session and its message", async () => {
    const id = await agentMessageId("thr_a", "msg_b");
    expect(id).toMatch(/^agent_[0-9a-f]{40}$/);
    expect(await agentMessageId("thr_a", "msg_b")).toBe(id);
    expect(await agentMessageId("thr_a", "msg_c")).not.toBe(id);
  });
  it("names the message a row of words is part of", () => {
    expect(replyKeyOf("m1:3")).toBe("m1");
    expect(replyKeyOf("live:abc:0")).toBe("live:abc");
    expect(replyKeyOf("plain")).toBe("plain");
  });
});

describe("folding a session's work above its replies", () => {
  it("puts the steps since the last reply above the next, across people's messages", () => {
    const folded = foldWork([
      said("u1", "user"),
      work("m1:0"),
      work("m1:1"),
      said("m2:0", "assistant", "Found it."),
      work("m2:1"),
      said("u2", "user"),
      work("m3:0"),
      said("m3:1", "assistant", "Done."),
      work("m4:0"),
    ]);
    expect(ids(folded.before.get("m2"))).toEqual(["m1:0", "m1:1"]);
    // The call after a reply's words is the next reply's work, a person's message between.
    expect(ids(folded.before.get("m3"))).toEqual(["m2:1", "m3:0"]);
    expect(ids(folded.after)).toEqual(["m4:0"]);
  });
  it("leaves a reply's work with what comes after until the reply is in the thread", () => {
    const folded = foldWork(
      [work("m1:0"), said("m1:1", "assistant", "Said."), work("m2:0")],
      (key) => key !== "m1",
    );
    expect(folded.before.size).toBe(0);
    expect(ids(folded.after)).toEqual(["m1:0", "m2:0"]);
  });
  it("gives a reply of several parts the work between them, and a reply with no work none", () => {
    const folded = foldWork([
      said("m1:0", "assistant", "First."),
      work("m1:1"),
      said("m1:2", "assistant", "Then."),
      said("m2:0", "assistant", "  "),
    ]);
    expect(ids(folded.before.get("m1"))).toEqual(["m1:1"]);
    expect(folded.before.has("m2")).toBe(false);
    expect(folded.after).toEqual([]);
  });
  it("keeps the cards the session's timeline draws (a request for secrets) out of the fold", () => {
    const folded = foldWork([
      work("m1:0"),
      card("secret", "secret_request"),
      said("m1:1", "assistant", "Saved it."),
      card("sub", "subagent"),
      card("old", "handoff", "superseded"),
      card("asked", "secret_request", "superseded"),
    ]);
    expect(ids(folded.before.get("m1"))).toEqual(["m1:0"]);
    expect(cardIds(folded.cardsBefore.get("m1"))).toEqual(["secret"]);
    // A superseded attempt's cards fold away with it, but one still answerable stays.
    expect(cardIds(folded.cardsAfter)).toEqual(["sub", "asked"]);
  });
});

describe("the line above the reply box", () => {
  it("reads the session's row, else what the message said", () => {
    const told: ChannelSession = { id: "thr", status: "waiting", quiet: false };
    expect(sessionStatusOf(undefined, told)).toBe("waiting");
    expect(sessionStatusOf(undefined, null)).toBe("idle");
    expect(sessionStatusOf({ status: "working", settledAt: null }, told)).toBe("working");
    expect(sessionStatusOf({ status: "error", settledAt: null }, told)).toBe("failed");
    expect(sessionStatusOf({ status: "idle", settledAt: 5 }, told)).toBe("settled");
    expect(sessionStatusOf({ status: "idle", settledAt: null }, told)).toBe("idle");
  });
  it("names the model and effort as the picker does", () => {
    const catalog = {
      models: [
        { id: "anthropic/opus-5.5", name: "Opus 5.5", thinking: ["low", "high", "xhigh"] },
        { id: "echo/echo", name: "Echo" },
      ],
      defaultModel: "anthropic/opus-5.5",
    } as unknown as ModelCatalog;
    expect(modelWords(catalog, "anthropic/opus-5.5", "high")).toBe("Opus 5.5 high");
    expect(modelWords(catalog, "anthropic/opus-5.5", "xhigh")).toBe("Opus 5.5 extra high");
    expect(modelWords(catalog, "anthropic/opus-5.5", "off")).toBe("Opus 5.5");
    expect(modelWords(null, "echo/echo-1", "medium")).toBe("echo-1 medium");
    expect(modelWords(catalog, "echo/echo", "medium")).toBe("Echo");
  });
  it("says whose sign-in pays", () => {
    const nameOf = (id: string) => (id === "ada" ? "Ada Lovelace" : "");
    expect(payerWords("me", "me", nameOf)).toBe("Your sign-in");
    expect(payerWords("ada", "me", nameOf)).toBe("Ada’s sign-in");
    expect(payerWords("who", "me", nameOf)).toBe("Its owner’s sign-in");
  });
  it("offers someone else's session what its owner can run, as the server said", () => {
    const catalog = {
      models: [
        { id: "a", name: "A", source: "personal" },
        { id: "b", name: "B", source: "workspace" },
        { id: "c", name: "C" },
      ],
      defaultModel: "a",
    } as unknown as ModelCatalog;
    expect(modelsFor(catalog, true, null, "a")).toBe(catalog);
    const theirs = [{ id: "z", name: "Z" }] as unknown as ModelCatalog["models"];
    expect(modelsFor(catalog, false, theirs, "z")?.models.map((one) => one.id)).toEqual(["z"]);
    // Until the server has said, only the model it is on.
    expect(modelsFor(catalog, false, null, "b")?.models.map((one) => one.id)).toEqual(["b"]);
    expect(modelsFor(null, false, null, "b")?.models).toEqual([]);
  });
});

describe("a session that waits for someone to pay", () => {
  const pause = (over: Partial<ThreadPause> = {}): ThreadPause => ({
    kind: "limit",
    reason: "Lin’s ChatGPT sign-in reached its limit",
    payerId: "lin",
    at: 0,
    ...over,
  });
  const time = (at: number) => `T${at}`;
  it("is paused, not failed", () => {
    const summary = { status: "error", settledAt: null, paused: pause() } as const;
    expect(sessionStatusOf(summary, null)).toBe("paused");
    expect(sessionStatusOf({ ...summary, status: "working" }, null)).toBe("working");
    expect(sessionStatusOf({ status: "error", settledAt: null }, null)).toBe("failed");
  });
  it("says when it resets, who can carry it on, and that its work stays", () => {
    expect(
      pausedLine({ pause: pause({ resetAt: 5_000 }), place: "#storefront", now: 1_000, time }),
    ).toBe(
      "It resets at T5000. Anyone in #storefront can carry this on with their own sign-in. The branch and the sandbox stay as they are.",
    );
    expect(pausedLine({ pause: pause({ resetAt: 500 }), place: null, now: 1_000, time })).toBe(
      "Either of you can carry this on with your own sign-in. The branch and the sandbox stay as they are.",
    );
    expect(
      pausedLine({ pause: pause({ kind: "no_sign_in" }), place: "#general", now: 0, time }),
    ).toBe("Anyone in #general can carry this on with their own sign-in.");
  });
  it("carries on with the session's model where the person has it, else their default", () => {
    const catalog = {
      models: [{ id: "a" }, { id: "b" }],
      defaultModel: "b",
      defaultThinking: "low",
    } as unknown as ModelCatalog;
    const session = { model: "a", thinking: "high" } as const;
    expect(takeoverChoice(catalog, session, null)).toEqual(session);
    expect(takeoverChoice(catalog, { model: "x", thinking: "high" }, null)).toEqual({
      model: "b",
      thinking: "low",
    });
    expect(takeoverChoice(catalog, session, { model: "b", thinking: undefined })).toEqual({
      model: "b",
      thinking: undefined,
    });
    expect(takeoverChoice(null, session, null)).toBeNull();
  });
});

describe("a start that failed", () => {
  const NOW = 1_000_000;
  const message = (over: Partial<ChannelMessage> = {}): ChannelMessage => ({
    id: "m",
    channelId: "c",
    parentId: null,
    author: "person:me",
    text: "@Agent look",
    mentions: [],
    n: 1,
    seq: 1,
    createdAt: NOW - 1000,
    editedAt: null,
    deletedAt: null,
    reactions: [],
    replyCount: 0,
    lastReplyAt: null,
    repliers: [],
    session: null,
    ...over,
  });
  const of = (over: Partial<ChannelMessage>, session: ChannelSession | null = null) =>
    startFailureOf({ message: message(over), session, me: "me", now: NOW, pending: false });
  it("is said at once with the server's reason", () => {
    expect(of({ startError: "No sign-in for that model" })).toEqual({
      reason: "No sign-in for that model",
    });
  });
  it("is said without one once the mention waited too long", () => {
    expect(of({})).toBeNull();
    expect(of({ createdAt: NOW - START_GRACE_MS })).toEqual({ reason: null });
  });
  it("is said only of the person's own mention of the agent, in a thread with no session", () => {
    const old = NOW - START_GRACE_MS * 2;
    expect(of({ createdAt: old, author: "person:ada" })).toBeNull();
    expect(of({ createdAt: old, text: "hi @agents" })).toBeNull();
    expect(of({ createdAt: old }, { id: "thr", status: "idle", quiet: false })).toBeNull();
    expect(of({ createdAt: old, deletedAt: NOW })).toBeNull();
    expect(
      startFailureOf({
        message: message({ startError: "x" }),
        session: null,
        me: "me",
        now: NOW,
        pending: true,
      }),
    ).toBeNull();
  });
});

describe("mentions and places", () => {
  const people: Mentionable[] = [{ id: "ada", name: "Ada Lovelace" }];
  it("offers the agent first, while what was typed could be its name", () => {
    expect(withAgent("", people).map((one) => one.name)).toEqual(["Agent", "Ada Lovelace"]);
    expect(withAgent("Ag", people).map((one) => one.name)).toEqual(["Agent", "Ada Lovelace"]);
    expect(withAgent("ad", people).map((one) => one.name)).toEqual(["Ada Lovelace"]);
  });
  it("names a session's place under its title in the inbox", () => {
    expect(placeLabelOf(undefined, undefined)).toBeNull();
    expect(
      placeLabelOf({ id: "c", kind: "channel", name: "storefront", messageId: "m" }, undefined),
    ).toBe("# storefront");
    expect(
      placeLabelOf({ id: "d", kind: "direct", name: "", messageId: "m" }, "Ada Lovelace"),
    ).toBe("Ada Lovelace");
    expect(placeLabelOf({ id: "d", kind: "direct", name: "", messageId: "m" }, undefined)).toBe(
      "Direct message",
    );
  });
});
