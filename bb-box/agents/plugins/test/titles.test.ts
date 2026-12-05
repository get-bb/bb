// A thread's title: its first message's first line at once, then a few words from a small model
// of the provider the thread runs on, asked with the same sign-in. No real provider is asked.
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import type { Provider } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createModelAccessPlugin } from "../model-access/server.ts";
import { type Bb, deployment, newThread, settled } from "./helpers.ts";

const BIG = "standin/kind-big-2";
const TITLE_REQUEST = "Write a";

/**
 * A provider with a big model and a small one. The big one answers messages; whichever is asked
 * for a title answers with what the test last set, after the test lets it.
 */
function standIn() {
  const cost = (each: number) => ({
    input: each,
    output: each,
    cacheRead: 0,
    cacheWrite: 0,
  });
  const faux = fauxProvider({
    provider: "standin",
    models: [
      { id: "kind-big-2", name: "Big", cost: cost(10) },
      { id: "kind-small-2", name: "Small", cost: cost(1) },
    ],
    tokensPerSecond: 100_000,
  });
  const seen = {
    titles: [] as { model: string; key: string | undefined; prompt: string }[],
  };
  const script = {
    title: "A Generated Title",
    gate: Promise.resolve() as Promise<unknown>,
  };
  const answering =
    (name: "stream" | "streamSimple") =>
    (model: { id: string }, context: never, options?: { apiKey?: string }) => {
      const prompt = JSON.stringify(context);
      const titling =
        prompt.includes(TITLE_REQUEST) && prompt.includes("Editorial rules");
      if (titling)
        seen.titles.push({ model: model.id, key: options?.apiKey, prompt });
      const { title, gate } = script;
      faux.setResponses([
        titling
          ? async () => {
              await gate;
              return fauxAssistantMessage(title);
            }
          : () => fauxAssistantMessage("Done."),
      ]);
      return faux.provider[name](model as never, context, options as never);
    };
  const provider = {
    ...faux.provider,
    id: "standin",
    name: "Stand-in",
    getModels: () => faux.provider.getModels(),
    stream: answering("stream"),
    streamSimple: answering("streamSimple"),
    auth: {
      apiKey: {
        name: "API key",
        login: async (ask: { prompt(question: object): Promise<string> }) => ({
          type: "api_key",
          key: await ask.prompt({ type: "secret", message: "Paste the key" }),
        }),
        resolve: async ({ credential }: { credential?: { key?: string } }) =>
          credential?.key === undefined
            ? undefined
            : { auth: { apiKey: credential.key } },
      },
    },
  } as unknown as Provider;
  return { provider, seen, script };
}

describe("a thread's title", () => {
  let bb: Bb;
  let sent = 0;
  const one = standIn();

  const summary = (threadId: string) =>
    bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${threadId}`);
  const say = async (threadId: string, text: string): Promise<ThreadState> => {
    const before = (
      await bb.api<{ messages: unknown[] }>(
        "sawyer",
        "GET",
        `/api/v1/threads/${threadId}/state`,
      )
    ).messages.length;
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: `titles-test-${++sent}`,
    });
    return bb.follow(
      "sawyer",
      threadId,
      (s) => settled(s) && s.messages.length >= before + 2,
    );
  };
  const titled = async (threadId: string, title: string) => {
    const until = Date.now() + 10_000;
    for (;;) {
      const found = await summary(threadId);
      if (found.title === title || Date.now() > until) return found;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  beforeAll(async () => {
    bb = await deployment({}, [
      createModelAccessPlugin({ providers: () => [one.provider] }),
    ]);
    await bb.api("sawyer", "PUT", "/api/v1/model-access/sign-ins/key", {
      scope: "personal",
      provider: "standin",
      key: "sk-sawyer-own",
    });
  });
  afterAll(() => bb.close());

  it("is the first line of the first message at once, then what a small model made of it", async () => {
    const gate = Promise.withResolvers<void>();
    Object.assign(one.script, {
      title: "Fix Thread Auto Naming",
      gate: gate.promise,
    });
    one.seen.titles.length = 0;
    const thread = await newThread(bb, "sawyer", { model: BIG });
    expect(thread.title).toBe("New thread");
    await say(
      thread.id,
      "I noticed that auto naming the thread titles doesn't work\nPlease fix it",
    );
    expect((await summary(thread.id)).title).toBe(
      "I noticed that auto naming the thread titles doesn't work",
    );
    gate.resolve();
    expect((await titled(thread.id, "Fix Thread Auto Naming")).title).toBe(
      "Fix Thread Auto Naming",
    );
    // The small model of the same provider, with the sign-in the thread's own requests use.
    expect(one.seen.titles.map(({ model, key }) => [model, key])).toEqual([
      ["kind-small-2", "sk-sawyer-own"],
    ]);
    expect(one.seen.titles[0]!.prompt).toContain(
      "auto naming the thread titles",
    );
    // The thread's own copy, which an open tab follows, says the same.
    const state = await bb.api<ThreadState>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/state`,
    );
    expect(state.info.title).toBe("Fix Thread Auto Naming");

    // Only the first message titles a thread.
    await say(thread.id, "and another thing");
    expect(one.seen.titles).toHaveLength(1);
    expect((await summary(thread.id)).title).toBe("Fix Thread Auto Naming");
  });

  it("leaves a title someone gave while the model was writing one", async () => {
    const gate = Promise.withResolvers<void>();
    Object.assign(one.script, {
      title: "The Model's Title",
      gate: gate.promise,
    });
    one.seen.titles.length = 0;
    const thread = await newThread(bb, "sawyer", { model: BIG });
    await say(thread.id, "rename me");
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, {
      title: "My own name",
    });
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(one.seen.titles).toHaveLength(1);
    expect((await summary(thread.id)).title).toBe("My own name");
  });

  it("leaves a thread that was named before its first message alone", async () => {
    one.seen.titles.length = 0;
    const thread = await newThread(bb, "sawyer", { model: BIG });
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, {
      title: "Named first",
    });
    await say(thread.id, "hello there");
    expect(one.seen.titles).toHaveLength(0);
    expect((await summary(thread.id)).title).toBe("Named first");
  });

  it("is written again when someone asks, from what was said so far", async () => {
    Object.assign(one.script, {
      title: "First Title",
      gate: Promise.resolve(),
    });
    const thread = await newThread(bb, "sawyer", { model: BIG });
    await say(thread.id, "look into the flaky login test");
    await titled(thread.id, "First Title");

    const gate = Promise.withResolvers<void>();
    Object.assign(one.script, {
      title: "Flaky Login Test",
      gate: gate.promise,
    });
    one.seen.titles.length = 0;
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, {
      retitle: true,
    });
    // A list is told one is on its way, and that it is no longer once it has come.
    const until = Date.now() + 5_000;
    let during = await summary(thread.id);
    while (during.facts?.retitling === undefined && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      during = await summary(thread.id);
    }
    expect(during.facts?.retitling).toBeDefined();
    expect(during.title).toBe("First Title");
    gate.resolve();
    const after = await titled(thread.id, "Flaky Login Test");
    expect(after.title).toBe("Flaky Login Test");
    expect(one.seen.titles).toHaveLength(1);
    expect(one.seen.titles[0]!.prompt).toContain(
      "look into the flaky login test",
    );
    expect(one.seen.titles[0]!.prompt).toContain("Done.");
    expect(one.seen.titles[0]!.prompt).toContain("First Title");
    const done = Date.now() + 5_000;
    let rested = await summary(thread.id);
    while (rested.facts?.retitling !== undefined && Date.now() < done) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      rested = await summary(thread.id);
    }
    expect(rested.facts?.retitling).toBeUndefined();
  });

  it("keeps the first line when the model gives nothing", async () => {
    Object.assign(one.script, { title: "", gate: Promise.resolve() });
    one.seen.titles.length = 0;
    const thread = await newThread(bb, "sawyer", { model: BIG });
    await say(thread.id, "a thread nobody could title");
    // The small model, and then the thread's own.
    const until = Date.now() + 5_000;
    while (one.seen.titles.length < 2 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(one.seen.titles.map((asked) => asked.model)).toEqual([
      "kind-small-2",
      "kind-big-2",
    ]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await summary(thread.id)).title).toBe(
      "a thread nobody could title",
    );
  });
});

describe("a thread on the echo model", () => {
  it("keeps its first line, and no model is asked for a title", async () => {
    const one = standIn();
    const bb = await deployment({}, [
      createModelAccessPlugin({ providers: () => [one.provider] }),
    ]);
    const thread = await newThread(bb);
    expect(thread.model).toBe("echo/echo-1");
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "hello echo",
      requestId: "titles-test-echo",
    });
    const state = await bb.follow("sawyer", thread.id, settled);
    expect(JSON.stringify(state.messages.at(-1))).toContain(
      "You said: hello echo",
    );
    expect(one.seen.titles).toHaveLength(0);
    expect(state.info.title).toBe("hello echo");
  });
});
