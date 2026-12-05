import {
  definePlugin,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKeepGoingPlugin } from "../keep-going/server.ts";
import type { Summary } from "../usage/contract.ts";
import { THREADS_KEPT } from "../usage/contract.ts";
import { type Book, count, monthOf, usagePlugin } from "../usage/server.ts";
import { type Bb, deployment, newThread, settled, toolsOf } from "./helpers.ts";

const LIMIT = (usd: number) =>
  `This workspace has reached its spend limit of $${usd} for the month. The owner can raise it under Settings.`;

const summaryOf = (bb: Bb, user: string) =>
  bb.api<Summary>(user, "GET", "/api/v1/usage");

/**
 * A thread reports when its run has come to rest, which is a moment after it reads as settled.
 * One that is unloaded in that moment (`AGENTS_TEST_EVICT=1` does it before every request) reports
 * when it is next woken, so the threads that are waited for are looked at as well.
 */
async function summaryWhen(
  bb: Bb,
  user: string,
  done: (summary: Summary) => boolean,
  threadIds: string[],
): Promise<Summary> {
  const until = Date.now() + 10_000;
  for (;;) {
    for (const threadId of threadIds) {
      await bb.api(user, "GET", `/api/v1/threads/${threadId}/state`);
    }
    const summary = await summaryOf(bb, user);
    if (done(summary)) return summary;
    if (Date.now() > until) {
      throw new Error(
        `The summary never got there: ${JSON.stringify(summary)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

let sent = 0;
const send = (bb: Bb, user: string, threadId: string, text: string) =>
  bb.request(user, "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: `usage-${++sent}`,
  });

/** Write in a thread and wait for the answer. */
async function say(bb: Bb, user: string, threadId: string, text: string) {
  const before = (
    await bb.api<{ messages: unknown[] }>(
      user,
      "GET",
      `/api/v1/threads/${threadId}/state`,
    )
  ).messages.length;
  const response = await send(bb, user, threadId, text);
  expect(response.status).toBe(202);
  await bb.follow(
    user,
    threadId,
    (state) => settled(state) && state.messages.length >= before + 2,
  );
}

const tokens = (tally: { input: number; output: number }) =>
  tally.input + tally.output;

describe("usage", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [usagePlugin]);
  });
  afterAll(() => bb.close());

  it("counts what a thread spent for the month, the person and the model, once", async () => {
    const thread = await newThread(bb);
    await say(bb, "sawyer", thread.id, "hello");
    const first = await summaryWhen(
      bb,
      "sawyer",
      (summary) => tokens(summary.total) > 0,
      [thread.id],
    );

    expect(first.month).toBe(monthOf(Date.now()));
    expect(first.members).toHaveLength(1);
    expect(first.members[0]).toMatchObject({
      userId: "sawyer",
      name: "Sawyer",
    });
    expect(tokens(first.members[0]!)).toBe(tokens(first.total));
    expect(first.models).toHaveLength(1);
    expect(first.models[0]!.model).toContain("/");
    expect(tokens(first.models[0]!)).toBe(tokens(first.total));
    expect(first.threads).toEqual([
      { threadId: thread.id, title: expect.any(String), ...first.total },
    ]);
    expect(first.budget).toEqual({
      monthlyUsd: null,
      source: "none",
      spentUsd: 0,
      remainingUsd: null,
      reached: false,
    });

    // Reading again, and again after the thread was looked at, counts nothing twice.
    await bb.api("sawyer", "GET", `/api/v1/threads/${thread.id}/state`);
    expect((await summaryOf(bb, "sawyer")).total).toEqual(first.total);

    // A second answer adds to the same rows.
    await say(bb, "sawyer", thread.id, "and again");
    const second = await summaryWhen(
      bb,
      "sawyer",
      (summary) => tokens(summary.total) > tokens(first.total),
      [thread.id],
    );
    expect(second.threads).toMatchObject([
      { threadId: thread.id, ...second.total },
    ]);
    expect(typeof second.threads[0]!.title).toBe("string");
    expect(second.members).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await summaryOf(bb, "sawyer")).total).toEqual(second.total);
  });

  it("counts two people apart, shows the owner both and a member only what is hers", async () => {
    await bb.person("maya");
    // What the thread before this one spent, all of it Sawyer's.
    const earlier = tokens((await summaryOf(bb, "sawyer")).total);
    const hers = await newThread(bb, "maya", { private: false });
    await say(
      bb,
      "maya",
      hers.id,
      "a longer message, so that the two are told apart",
    );
    const his = await newThread(bb, "sawyer", { private: false });
    await say(bb, "sawyer", his.id, "hi");

    const counted = (next: Summary) =>
      [hers.id, his.id].every((id) =>
        next.threads.some((row) => row.threadId === id),
      );
    const summary = await summaryWhen(bb, "sawyer", counted, [hers.id, his.id]);
    const of = (userId: string) =>
      summary.members.find((member) => member.userId === userId)!;
    expect(tokens(of("maya"))).toBeGreaterThan(0);
    expect(tokens(of("sawyer"))).toBeGreaterThan(earlier);
    expect(tokens(of("maya")) + tokens(of("sawyer"))).toBe(
      tokens(summary.total),
    );
    const row = (threadId: string) =>
      summary.threads.find((item) => item.threadId === threadId)!;
    expect(tokens(row(hers.id))).toBe(tokens(of("maya")));
    expect(tokens(row(his.id))).toBe(tokens(of("sawyer")) - earlier);

    // Maya, a member, sees what she spent, in her own thread, and the server's budget and
    // limits: not his, though she reads his thread, nor what the server spent in all.
    const mine = await summaryOf(bb, "maya");
    expect(mine.members).toEqual([of("maya")]);
    expect(mine.threads.map((one) => one.threadId)).toEqual([hers.id]);
    expect(mine.total).toEqual({
      input: of("maya").input,
      output: of("maya").output,
      cost: of("maya").cost,
    });
    expect(mine.models).toEqual([]);
    expect(mine).toHaveProperty("budget");
    expect(mine).toHaveProperty("limits");
  });

  it("lets the owner set the budget, and not a member", async () => {
    await bb.person("jon");
    const refused = await bb.request("jon", "PUT", "/api/v1/usage/budget", {
      monthlyUsd: 10,
    });
    expect(refused.status).toBe(403);
    expect((await summaryOf(bb, "jon")).budget.monthlyUsd).toBeNull();

    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", { monthlyUsd: 10 });
    expect((await summaryOf(bb, "jon")).budget).toEqual({
      monthlyUsd: 10,
      source: "workspace",
      spentUsd: 0,
      remainingUsd: 10,
      reached: false,
    });

    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", {
      monthlyUsd: null,
    });
    expect((await summaryOf(bb, "jon")).budget.source).toBe("none");
  });
});

describe("usage: what a turn of the echo model is counted as", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [usagePlugin]);
  });
  afterAll(() => bb.close());

  // Every request to a model carries the whole conversation: what the model is told before it
  // (the prompt's sections and every tool's definition, some ten thousand tokens of them with
  // the built-in plugins) and every message so far. The echo model counts four characters a
  // token, and each request is counted for all of it, once. So a first "hello" is some ten
  // thousand tokens in, the next message as many again and a little more, and a message that
  // has a tool called twice that: one request that asks for the tool and one with its result.
  it("counts the whole conversation for each request, and no request twice", async () => {
    const thread = await newThread(bb);
    const inAfter = async (more: number) =>
      (
        await summaryWhen(
          bb,
          "sawyer",
          (summary) => summary.total.input > more,
          [thread.id],
        )
      ).total.input;

    await say(bb, "sawyer", thread.id, "hello");
    const first = await inAfter(0);
    // The prompt and the tools: far more than the five letters that were typed.
    expect(first).toBeGreaterThan(2_000);

    // The second request holds all of the first, and the two short messages since.
    await say(bb, "sawyer", thread.id, "and again");
    const second = (await inAfter(first)) - first;
    expect(second).toBeGreaterThan(first);
    expect(second).toBeLessThan(first + 200);

    // A tool call is two requests, each with everything before it.
    await say(
      bb,
      "sawyer",
      thread.id,
      `/tool bash ${JSON.stringify({ command: "echo hi" })}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const third = (await inAfter(first + second)) - first - second;
    expect(third).toBeGreaterThan(2 * second);
    expect(third).toBeLessThan(2 * second + 400);
  });
});

describe("usage: the budget", () => {
  let bb: Bb;
  beforeAll(async () => {
    // A dollar a token, so that the echo model, which costs nothing, spends something.
    bb = await deployment({ AGENTS_TEST_PRICE_PER_MTOK: "1000000" }, [
      usagePlugin,
    ]);
  });
  afterAll(() => bb.close());

  it("refuses new work once the limit is reached, and takes it again when it is raised", async () => {
    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", { monthlyUsd: 1 });
    const thread = await newThread(bb);
    await say(bb, "sawyer", thread.id, "hello");
    const summary = await summaryWhen(
      bb,
      "sawyer",
      (next) => next.budget.reached,
      [thread.id],
    );
    expect(summary.total.cost).toBe(tokens(summary.total));
    expect(summary.budget).toMatchObject({ monthlyUsd: 1, remainingUsd: 0 });

    const refused = await send(bb, "sawyer", thread.id, "more");
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain(LIMIT(1));
    // Another thread is refused too, and nothing more was spent.
    const other = await newThread(bb);
    expect((await send(bb, "sawyer", other.id, "hello")).status).toBe(403);
    // So is a thread that is started with its first message.
    const started = await bb.request("sawyer", "POST", "/api/v1/threads", {
      text: "hello",
    });
    expect(started.status).toBe(403);
    expect(await started.text()).toContain(LIMIT(1));
    expect((await summaryOf(bb, "sawyer")).total).toEqual(summary.total);

    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", {
      monthlyUsd: 1_000_000,
    });
    await say(bb, "sawyer", thread.id, "more");
    const after = await summaryWhen(
      bb,
      "sawyer",
      (next) => next.total.cost > summary.total.cost,
      [thread.id],
    );
    expect(after.budget.reached).toBe(false);
    expect(after.budget.remainingUsd).toBe(1_000_000 - after.total.cost);
  });
});

const rowsOf = (state: ThreadState) =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "row" ? [part] : [])),
  );
const stateOf = (bb: Bb, threadId: string) =>
  bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
const atRest = (state: ThreadState) =>
  !state.busy && state.status !== "working";
/** What a thread has been counted as costing, once the server has heard of all of it. */
const costOfThread = async (bb: Bb, threadId: string, atLeast = 0) => {
  const cost = (summary: Summary) =>
    summary.threads.find((row) => row.threadId === threadId)?.cost ?? 0;
  return cost(
    await summaryWhen(bb, "sawyer", (next) => cost(next) > atLeast, [threadId]),
  );
};

describe("usage: what a round and a thread may cost", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_TEST_PRICE_PER_MTOK: "1000000" }, [
      usagePlugin,
    ]);
  });
  afterAll(() => bb.close());

  it("lets the owner set the limits, and not a member", async () => {
    await bb.person("jon");
    const refused = await bb.request("jon", "PUT", "/api/v1/usage/limits", {
      perRoundUsd: 1,
    });
    expect(refused.status).toBe(403);
    const none = {
      perRoundUsd: null,
      perRoundSource: "none",
      perThreadUsd: null,
      perThreadSource: "none",
    };
    expect((await summaryOf(bb, "jon")).limits).toEqual(none);

    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", { perRoundUsd: 2 });
    // Each is set by itself: the one that is left out stays as it was.
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", { perThreadUsd: 9 });
    expect((await summaryOf(bb, "jon")).limits).toEqual({
      perRoundUsd: 2,
      perRoundSource: "workspace",
      perThreadUsd: 9,
      perThreadSource: "workspace",
    });
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", {
      perRoundUsd: null,
      perThreadUsd: null,
    });
    expect((await summaryOf(bb, "jon")).limits).toEqual(none);
  });

  it("stops a round at its limit, says so, and takes the next message as a new round", async () => {
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", {
      perRoundUsd: 1,
      perThreadUsd: null,
    });
    const thread = await newThread(bb);
    const tool = (text: string) =>
      `/tool bash ${JSON.stringify({ command: `echo ${text}` })}`;
    expect((await send(bb, "sawyer", thread.id, tool("one"))).status).toBe(202);
    const stopped = await bb.follow(
      "sawyer",
      thread.id,
      (state) => atRest(state) && rowsOf(state).length === 1,
    );
    expect(rowsOf(stopped)[0]).toMatchObject({
      kind: "usage.stopped",
      title: "Round limit reached",
      detail:
        "Stopped: this round reached its limit of $1. Send another message to carry on.",
    });
    // The tool ran, and the model was not asked again: it never said what came of it.
    expect(toolsOf(stopped).map((call) => call.status)).toEqual(["done"]);
    expect(stopped.messages.at(-1)?.role).not.toBe("assistant");
    const first = await costOfThread(bb, thread.id);

    // Nothing sets it going again, and the next message is a round of its own with its own
    // limit: it is taken, and stopped where the first was and not before.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(toolsOf(await stateOf(bb, thread.id))).toHaveLength(1);
    expect((await send(bb, "sawyer", thread.id, tool("two"))).status).toBe(202);
    const again = await bb.follow(
      "sawyer",
      thread.id,
      (state) => atRest(state) && rowsOf(state).length === 2,
    );
    expect(toolsOf(again).map((call) => call.status)).toEqual(["done", "done"]);
    expect(await costOfThread(bb, thread.id, first)).toBeGreaterThan(first);
  });

  it("counts a round from where it began, after the thread was unloaded too", async () => {
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", {
      perRoundUsd: 1e9,
      perThreadUsd: null,
    });
    const thread = await newThread(bb);
    await say(bb, "sawyer", thread.id, "hello");
    const first = await costOfThread(bb, thread.id);
    await say(bb, "sawyer", thread.id, "hello");
    const two = await costOfThread(bb, thread.id, first);
    // More than a round costs and less than the thread has spent: the next round ends by itself
    // only if it is counted from where it began, and not from the thread's beginning.
    const limit = two - 1;
    expect(two - first).toBeLessThan(limit);
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", {
      perRoundUsd: limit,
    });
    await bb.evict();
    await say(
      bb,
      "sawyer",
      thread.id,
      `/tool bash ${JSON.stringify({ command: "echo hi" })}`,
    );
    const state = await stateOf(bb, thread.id);
    // It called its tool and said what came of it, which a stopped round does not get to.
    expect(toolsOf(state).map((call) => call.status)).toEqual(["done"]);
    expect(state.messages.at(-1)?.role).toBe("assistant");
    expect(await costOfThread(bb, thread.id, two)).toBeGreaterThan(limit);
    expect(rowsOf(await stateOf(bb, thread.id))).toEqual([]);
  });

  it("refuses a message to a thread that has reached its limit", async () => {
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", {
      perRoundUsd: null,
      perThreadUsd: 1,
    });
    const thread = await newThread(bb);
    await say(bb, "sawyer", thread.id, "hello");
    const refused = await send(bb, "sawyer", thread.id, "more");
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain(
      "This thread has reached its spend limit of $1. Start a new thread, or the owner can raise the limit under Settings.",
    );
    // Another thread has spent nothing yet, and is taken.
    const other = await newThread(bb);
    await say(bb, "sawyer", other.id, "hello");

    // A round that crosses the thread's limit while it runs is stopped as well.
    const working = await newThread(bb);
    await send(
      bb,
      "sawyer",
      working.id,
      `/tool bash ${JSON.stringify({ command: "echo hi" })}`,
    );
    const stopped = await bb.follow(
      "sawyer",
      working.id,
      (state) => atRest(state) && rowsOf(state).length === 1,
    );
    expect(rowsOf(stopped)[0]).toMatchObject({
      kind: "usage.stopped",
      title: "Thread limit reached",
    });
    await bb.api("sawyer", "PUT", "/api/v1/usage/limits", {
      perThreadUsd: null,
    });
  });
});

describe("usage: a round stopped for its limit, and the check that keeps an agent going", () => {
  it("is not set going again", async () => {
    // A judge that would set every run going again, and says when it is asked.
    let asked = 0;
    const eager = createKeepGoingPlugin({
      judge: {
        model: "tiny/judge",
        fetch: async () => {
          asked += 1;
          return Response.json({
            choices: [{ message: { content: "CONTINUE" } }],
          });
        },
      },
    });
    // Its creator signed in to OpenRouter, so that the judge would be asked if anything asked.
    const signedIn = definePlugin({
      manifest: { id: "model-access", name: "Model access", core: true },
      server(bb: ServerApi) {
        bb.add(threadHost.modelAccess, {
          providers: () => [],
          resolve: async (providerId) =>
            providerId === "openrouter"
              ? {
                  credential: { type: "api_key", key: "sk-or-sawyer" },
                  missing: "",
                }
              : { missing: "" },
        });
      },
    });
    const bb = await deployment({ AGENTS_TEST_PRICE_PER_MTOK: "1000000" }, [
      usagePlugin,
      eager,
      signedIn,
    ]);
    try {
      await bb.api("sawyer", "PUT", "/api/v1/usage/limits", { perRoundUsd: 1 });
      const thread = await newThread(bb);
      await send(
        bb,
        "sawyer",
        thread.id,
        `/tool bash ${JSON.stringify({ command: "echo hi" })}`,
      );
      await bb.follow(
        "sawyer",
        thread.id,
        (state) => atRest(state) && rowsOf(state).length === 1,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      const state = await stateOf(bb, thread.id);
      // Stopped as its user would stop it: the judge is not asked, and nothing follows the row.
      expect(asked).toBe(0);
      expect(atRest(state)).toBe(true);
      expect(toolsOf(state)).toHaveLength(1);
      expect(state.messages.at(-1)?.role).not.toBe("assistant");
    } finally {
      await bb.close();
    }
  });
});

describe("usage: the deployment's default limits", () => {
  it("hold for a server with none of its own", async () => {
    const bb = await deployment(
      { AGENTS_DEFAULT_ROUND_USD: "0.25", AGENTS_DEFAULT_THREAD_USD: "5" },
      [usagePlugin],
    );
    try {
      expect((await summaryOf(bb, "sawyer")).limits).toEqual({
        perRoundUsd: 0.25,
        perRoundSource: "default",
        perThreadUsd: 5,
        perThreadSource: "default",
      });
    } finally {
      await bb.close();
    }
  });
});

describe("usage: the deployment's default budget", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment(
      { AGENTS_TEST_PRICE_PER_MTOK: "1000000", AGENTS_DEFAULT_BUDGET_USD: "2" },
      [usagePlugin],
    );
  });
  afterAll(() => bb.close());

  it("holds for a server with no budget of its own", async () => {
    expect((await summaryOf(bb, "sawyer")).budget).toMatchObject({
      monthlyUsd: 2,
      source: "default",
      remainingUsd: 2,
      reached: false,
    });
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {},
    );
    await say(bb, "sawyer", thread.id, "hello");
    await summaryWhen(bb, "sawyer", (next) => next.budget.reached, [thread.id]);
    const refused = await send(bb, "sawyer", thread.id, "more");
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain(LIMIT(2));

    // A budget of the server's own takes the default's place.
    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", {
      monthlyUsd: 1_000_000,
    });
    expect((await summaryOf(bb, "sawyer")).budget.source).toBe("workspace");
    await say(bb, "sawyer", thread.id, "more");
  });
});

describe("usage: the server's book", () => {
  const one = (threadId: string, reportId: string, cost: number) => ({
    threadId,
    userId: "sawyer",
    reportId,
    models: [{ model: "echo/echo-1", input: 10, output: 1, cost }],
  });

  it("counts a report that is sent twice once", () => {
    const book: Book = { budget: null, months: {}, seen: [] };
    count(book, "2026-10", one("a", "r1", 2));
    count(book, "2026-10", one("a", "r1", 2));
    count(book, "2026-10", one("a", "r2", 3));
    expect(book.months["2026-10"]!.total).toEqual({
      input: 20,
      output: 2,
      cost: 5,
    });
    expect(book.months["2026-10"]!.threads).toEqual({
      a: { input: 20, output: 2, cost: 5 },
    });
  });

  it("keeps the most expensive threads and folds the rest together", () => {
    const book: Book = { budget: null, months: {}, seen: [] };
    const many = THREADS_KEPT + 10;
    for (let n = 1; n <= many; n++)
      count(book, "2026-10", one(`t${n}`, `r${n}`, n));
    const month = book.months["2026-10"]!;
    expect(Object.keys(month.threads)).toHaveLength(THREADS_KEPT);
    expect(month.threads.t1).toBeUndefined();
    expect(month.threads[`t${many}`]).toEqual({
      input: 10,
      output: 1,
      cost: many,
    });
    // The ten cheapest: 1 + 2 + ... + 10.
    expect(month.other).toEqual({ input: 100, output: 10, cost: 55 });
    expect(month.total.cost).toBe((many * (many + 1)) / 2);

    // A new month keeps the old one's totals, and its threads no longer by name.
    count(book, "2026-11", one("t1", "next", 1));
    expect(book.months["2026-10"]!.threads).toEqual({});
    expect(book.months["2026-10"]!.other.cost).toBe(month.total.cost);
    expect(book.months["2026-10"]!.members.sawyer!.cost).toBe(month.total.cost);
    expect(Object.keys(book.months["2026-11"]!.threads)).toEqual(["t1"]);
  });
});
