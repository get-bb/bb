import { describe, expect, it } from "vitest";
import {
  type ChatMessage,
  errorClassOf,
  type PendingRequest,
  pullRequestsOverAt,
  type Resource,
  shownPullRequest,
  threadFacts,
} from "../src/index.ts";

const user = (
  id: string,
  at: number,
  more: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text: `asked ${id}` }],
  status: "done",
  createdAt: at,
  author: { id: "sawyer", name: "Sawyer" },
  ...more,
});
const reply = (
  id: string,
  at: number,
  more: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: `answered ${id}` }],
  status: "done",
  createdAt: at,
  endedAt: at + 5,
  ...more,
});
const request = (
  id: string,
  kind: string,
  createdAt: number,
): PendingRequest => ({
  id,
  plugin: "test",
  kind,
  title: id,
  createdAt,
});
const of = (
  messages: ChatMessage[],
  more: Partial<Parameters<typeof threadFacts>[0]> = {},
) => threadFacts({ messages, busy: false, queued: [], requests: [], ...more });

describe("threadFacts", () => {
  it("says nothing happened in a thread with no messages", () => {
    expect(of([])).toEqual({
      latestRun: null,
      pending: null,
      lastUserMessageAt: null,
      latestMessage: null,
      queued: 0,
      queueHeld: false,
      lastError: null,
      pullRequests: [],
    });
  });

  it("carries the pull requests on the thread's list, the last few, and says which a list shows", () => {
    const tracked = (
      number: number,
      state?: Record<string, unknown>,
    ): Resource => ({
      id: `res_${number}`,
      kind: "pull-request",
      ownership: "referenced",
      title: `acme/widgets#${number}`,
      data: {
        host: "github.com",
        owner: "acme",
        repo: "widgets",
        number,
        url: `https://github.com/acme/widgets/pull/${number}`,
      },
      ...(state === undefined ? {} : { state: state as never }),
      addedBy: { type: "agent" },
      addedAt: 100 + number,
    });
    const read = {
      title: "Add b",
      state: "open",
      draft: true,
      review: "approved",
      checks: { state: "failing", passing: 1, failing: 2, pending: 0 },
      head: "feature",
      base: "main",
      updatedAt: 500,
      mergedAt: null,
      closedAt: null,
    };
    const facts = of([], {
      resources: [
        { ...tracked(9), kind: "folder" },
        tracked(1),
        tracked(2, read),
        tracked(3, {
          ...read,
          state: "merged",
          draft: false,
          mergedAt: 700,
          closedAt: 700,
        }),
      ],
    }).pullRequests!;
    expect(facts.map((one) => one.number)).toEqual([1, 2, 3]);
    // One nobody has read yet is open, by the name it was tracked under.
    expect(facts[0]).toMatchObject({
      title: "acme/widgets#1",
      state: "open",
      draft: false,
      updatedAt: 101,
      trackedAt: 101,
    });
    expect(facts[0]).not.toHaveProperty("checks");
    expect(facts[1]).toEqual({
      url: "https://github.com/acme/widgets/pull/2",
      host: "github.com",
      owner: "acme",
      repo: "widgets",
      number: 2,
      title: "Add b",
      state: "open",
      draft: true,
      checks: "failing",
      review: "approved",
      updatedAt: 500,
      mergedAt: null,
      closedAt: null,
      head: "feature",
      base: "main",
      trackedAt: 102,
    });
    expect(shownPullRequest(facts)!.number).toBe(2);
    // One a person linked says so; the agent's, and one from before this was recorded, do not.
    const by = (linkedBy?: string) =>
      of([], {
        resources: [
          {
            ...tracked(4),
            data: {
              ...(tracked(4).data as object),
              ...(linkedBy === undefined ? {} : { linkedBy }),
            },
          },
        ],
      }).pullRequests![0]!;
    expect(by("user").trackedBy).toBe("user");
    expect(by("agent")).not.toHaveProperty("trackedBy");
    expect(by()).not.toHaveProperty("trackedBy");
    expect(shownPullRequest(facts.slice(2))!.number).toBe(3);
    expect(shownPullRequest([])).toBeNull();
    const many = of([], {
      resources: Array.from({ length: 8 }, (_, at) => tracked(at + 1)),
    }).pullRequests!;
    expect(many.map((one) => one.number)).toEqual([4, 5, 6, 7, 8]);

    // Over, each after the person last wrote: the moment the last of them was.
    const merged = facts[2]!;
    expect(pullRequestsOverAt([merged], 600)).toBe(700);
    expect(
      pullRequestsOverAt(
        [merged, { ...merged, state: "closed", mergedAt: null, closedAt: 800 }],
        600,
      ),
    ).toBe(800);
    expect(pullRequestsOverAt([merged], 700)).toBeNull();
    expect(pullRequestsOverAt([merged, facts[1]!], 600)).toBeNull();
    expect(pullRequestsOverAt([], 0)).toBeNull();
    expect(pullRequestsOverAt(undefined, 0)).toBeNull();
  });

  it("names the latest run by the id its message was sent with, and says when it ended", () => {
    const facts = of([
      user("1", 10),
      reply("2", 11),
      user("3", 20, { clientId: "mine", intent: "start" }),
      reply("4", 21),
    ]);
    expect(facts.latestRun).toEqual({
      id: "mine",
      status: "completed",
      requestedAt: 20,
      startedAt: 20,
      endedAt: 26,
    });
    expect(facts.lastUserMessageAt).toBe(20);
    expect(facts.latestMessage).toEqual({
      id: "4",
      role: "assistant",
      text: "answered 4",
      at: 26,
    });
  });

  it("keeps a steer inside the run it joined, and a queued message's wait in its request time", () => {
    const steered = of(
      [
        user("1", 10, { intent: "start" }),
        user("2", 12, { clientId: "s", intent: "steer" }),
      ],
      { busy: true },
    );
    expect(steered.latestRun).toMatchObject({
      id: "1",
      status: "running",
      endedAt: null,
    });
    expect(steered.lastUserMessageAt).toBe(12);
    expect(steered.latestMessage).toMatchObject({ id: "s", role: "user" });
    const waited = of(
      [user("3", 30, { clientId: "q", intent: "queued", queuedAt: 25 })],
      {
        busy: true,
      },
    );
    expect(waited.latestRun).toMatchObject({
      id: "q",
      requestedAt: 25,
      startedAt: 30,
    });
  });

  it("says how a run that did not complete ended, and what failed it", () => {
    const failed = of([
      user("1", 10),
      reply("2", 11, {
        status: "error",
        error: "429 rate limit",
        errorClass: "usage_limit",
        parts: [],
      }),
    ]);
    expect(failed.latestRun!.status).toBe("failed");
    expect(failed.lastError).toEqual({
      message: "429 rate limit",
      class: "usage_limit",
    });
    expect(
      of([user("1", 10), reply("2", 11, { status: "aborted" })]).latestRun!
        .status,
    ).toBe("interrupted");
    // Stopped before the model said anything.
    expect(of([user("1", 10)])).toMatchObject({
      latestRun: { status: "interrupted", endedAt: 10 },
      lastError: null,
    });
  });

  it("says a run that was stopped was interrupted, and ended when it was stopped", () => {
    // Stopped while a tool ran: the reply had ended at 16, the call and the run at 40.
    const onTool = of([
      user("1", 10, { clientId: "c-1" }),
      reply("2", 11, {
        status: "aborted",
        endedAt: 40,
        parts: [
          {
            type: "tool",
            toolCallId: "t1",
            name: "bash",
            args: { command: "sleep 600" },
            status: "error",
            output: "Tool bash was aborted",
            endedAt: 40,
            aborted: true,
          },
        ],
      }),
    ]);
    expect(onTool.latestRun).toEqual({
      id: "c-1",
      status: "interrupted",
      requestedAt: 10,
      startedAt: 10,
      endedAt: 40,
    });
    // Stopping is not failing.
    expect(onTool.lastError).toBeNull();
    // Stopped while the model was writing, after a steer that it had taken in.
    const writing = of([
      user("1", 10),
      reply("2", 11),
      user("3", 20, { intent: "steer" }),
      reply("4", 21, { status: "aborted", endedAt: 33 }),
    ]);
    expect(writing.latestRun).toMatchObject({
      id: "1",
      status: "interrupted",
      endedAt: 33,
    });
    // A plugin's row written while the run was going has no time of its own: it takes the
    // time of what is before it, which is not when the run ended.
    const row: ChatMessage = {
      id: "5",
      role: "notice",
      parts: [
        { type: "row", kind: "commands.ended", title: "A command ended" },
      ],
      status: "done",
      createdAt: 21,
    };
    expect(
      of([
        user("1", 10),
        reply("4", 21, { status: "aborted", endedAt: 33 }),
        row,
      ]).latestRun,
    ).toMatchObject({
      status: "interrupted",
      endedAt: 33,
    });
    // While it is still going it is running, whatever its messages say.
    expect(
      of([user("1", 10), reply("2", 11, { status: "aborted", endedAt: 33 })], {
        busy: true,
      }).latestRun,
    ).toMatchObject({ status: "running", endedAt: null });
    // The run after a stopped one is its own.
    expect(
      of([
        user("1", 10),
        reply("2", 11, { status: "aborted", endedAt: 33 }),
        user("3", 50),
        reply("4", 51),
      ]).latestRun,
    ).toMatchObject({ id: "3", status: "completed", endedAt: 56 });
  });

  it("carries the run and the person's last message across a compaction that took them", () => {
    const compaction: ChatMessage = {
      id: "c",
      role: "notice",
      parts: [{ type: "notice", kind: "compaction", text: "summary" }],
      status: "done",
      createdAt: 40,
    };
    const told = {
      latestRun: {
        id: "mine",
        status: "running" as const,
        requestedAt: 10,
        startedAt: 10,
        endedAt: null,
      },
      lastUserMessageAt: 10,
    };
    // Compacted in the middle of a run that goes on: it is that run still, at work.
    const working = of([compaction, reply("5", 41, { status: "streaming" })], {
      busy: true,
      before: told,
    });
    expect(working.latestRun).toEqual({
      ...told.latestRun,
      status: "running",
      endedAt: null,
    });
    expect(working.lastUserMessageAt).toBe(10);
    // Once it ends, it ended as its replies after the notice say.
    expect(
      of([compaction, reply("5", 41)], { before: told }).latestRun,
    ).toEqual({
      ...told.latestRun,
      status: "completed",
      endedAt: 46,
    });
    // Compacted at rest: the run that had ended is kept as it was.
    const ended = {
      ...told.latestRun,
      status: "completed" as const,
      endedAt: 30,
    };
    expect(
      of([compaction], { before: { ...told, latestRun: ended } }).latestRun,
    ).toEqual(ended);
    // At work again after it, with no message: the same run, going on.
    expect(
      of([compaction, reply("6", 50, { status: "streaming" })], {
        busy: true,
        before: { ...told, latestRun: ended },
      }).latestRun,
    ).toMatchObject({ id: "mine", status: "running", endedAt: null });
    // At work with nothing told before it: at work since the notice.
    expect(of([compaction], { busy: true }).latestRun).toEqual({
      id: "c",
      status: "running",
      requestedAt: 40,
      startedAt: 40,
      endedAt: null,
    });
    // A message sent since begins a run of its own; what was told before is not read.
    expect(
      of([compaction, user("7", 60), reply("8", 61)], { before: told }),
    ).toMatchObject({
      latestRun: { id: "7", status: "completed" },
      lastUserMessageAt: 60,
    });
    // Without a compaction, what was told before is not read.
    expect(of([], { busy: true, before: told })).toMatchObject({
      latestRun: null,
      lastUserMessageAt: null,
    });
  });

  it("names the oldest request it waits on, and calls a kind it does not know `other`", () => {
    const facts = of([user("1", 10)], {
      busy: true,
      requests: [request("b", "approval", 30), request("a", "plan", 20)],
    });
    expect(facts.pending).toEqual({ id: "a", kind: "other", createdAt: 20 });
    expect(
      of([], { requests: [request("c", "secret", 5)] }).pending!.kind,
    ).toBe("secret");
  });

  it("counts what waits in the thread's own queue, not what the running work has yet to take in", () => {
    const facts = of([], {
      queued: [
        { id: "s", mode: "steer", text: "now", createdAt: 1, position: 0 },
        {
          id: "a",
          mode: "followUp",
          text: "next",
          createdAt: 2,
          position: 1,
          held: true,
        },
        {
          id: "b",
          mode: "followUp",
          text: "then",
          createdAt: 3,
          position: 2,
          held: true,
        },
      ],
    });
    expect(facts).toMatchObject({ queued: 2, queueHeld: true });
  });

  it("cuts the preview line to 240 characters", () => {
    const long = reply("2", 11, {
      parts: [{ type: "text", text: "x".repeat(500) }],
    });
    expect(of([user("1", 10), long]).latestMessage!.text).toHaveLength(240);
  });
});

describe("errorClassOf", () => {
  it("tells a usage or rate limit from another answer of the provider's, and from neither", () => {
    expect(
      errorClassOf('429 {"error":{"message":"Rate limit exceeded"}}'),
    ).toBe("usage_limit");
    expect(errorClassOf("402 insufficient credits")).toBe("usage_limit");
    expect(errorClassOf("500 internal server error")).toBe("provider_error");
    expect(errorClassOf("")).toBe("unknown");
    expect(errorClassOf(undefined)).toBe("unknown");
  });
});
