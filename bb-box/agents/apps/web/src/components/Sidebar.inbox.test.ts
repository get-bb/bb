import { ThreadId } from "@bb-box/agents-shared/types";
import { describe, expect, it } from "vite-plus/test";

import { inboxRank, inboxTimeOf, sortInboxThreads } from "./Sidebar.inbox";

type Runtime = Parameters<typeof sortInboxThreads>[0][number]["runtime"];

const thread = (
  id: string,
  at: string,
  input: {
    input?: boolean;
    approval?: boolean;
    runtime?: Runtime;
    sentAt?: string;
  } = {},
) => ({
  id: ThreadId.make(id),
  hasPendingApprovals: input.approval ?? false,
  hasPendingUserInput: input.input ?? false,
  runtime: input.runtime ?? null,
  latestUserMessageAt: input.sentAt ?? null,
  updatedAt: at,
});

const running = { status: "running" } as unknown as Runtime;

describe("the inbox's order", () => {
  it("puts what needs the person first, then what is working, then the rest newest first", () => {
    const sorted = sortInboxThreads([
      thread("old", "2026-11-14T08:00:00.000Z"),
      thread("working", "2026-11-14T07:00:00.000Z", { runtime: running }),
      thread("new", "2026-11-14T10:00:00.000Z"),
      thread("asks", "2026-11-14T06:00:00.000Z", { input: true }),
      thread("approval", "2026-11-14T09:00:00.000Z", { approval: true }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual([
      "approval",
      "asks",
      "working",
      "new",
      "old",
    ]);
  });

  it("orders by the time a row shows: the last message sent, else the last change", () => {
    const sent = thread("sent", "2026-11-14T08:00:00.000Z", {
      sentAt: "2026-11-14T11:00:00.000Z",
    });
    expect(inboxTimeOf(sent)).toBe("2026-11-14T11:00:00.000Z");
    expect(
      sortInboxThreads([
        thread("changed", "2026-11-14T10:00:00.000Z"),
        sent,
      ]).map((entry) => entry.id),
    ).toEqual(["sent", "changed"]);
  });

  it("ranks a thread by its status", () => {
    expect(inboxRank("input")).toBe(0);
    expect(inboxRank("approval")).toBe(0);
    expect(inboxRank("working")).toBe(1);
    expect(inboxRank("waiting")).toBe(1);
    expect(inboxRank("ready")).toBe(2);
    expect(inboxRank("failed")).toBe(2);
  });
});
