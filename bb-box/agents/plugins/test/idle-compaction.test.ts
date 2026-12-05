import type { ThreadState } from "@bb-box/agents-protocol";
import type { Context as ModelContext } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { type Bb, deployment, newThread } from "./helpers.ts";

/**
 * A thread at rest that holds a large context is compacted while its prompt is still cached
 * (`packages/server/src/thread/idle-compaction.ts`, whose own tests are in the server's), but
 * never one that waits on a person: here, a question of the `ask` plugin, with every built-in
 * plugin loaded.
 */

const SUMMARY = "## Goal\nCarry on.\n\n## Critical Context\n- (none)";
const AFTER_MS = 1_000;

const words = (tokens: number, word: string) =>
  `${word} `.repeat(Math.round((tokens * 4) / (word.length + 1)));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(
  look: () => Promise<T>,
  done: (value: T) => boolean,
  ms = 15_000,
) {
  const end = Date.now() + ms;
  let value = await look();
  while (!done(value)) {
    if (Date.now() > end)
      throw new Error(
        `Waited too long: ${JSON.stringify(value).slice(0, 800)}`,
      );
    await sleep(50);
    value = await look();
  }
  return value;
}

const compacted = (state: ThreadState) =>
  state.messages.some((message) =>
    message.parts.some(
      (part) => part.type === "notice" && part.kind === "compaction",
    ),
  );

let bb: Bb | undefined;
afterEach(async () => {
  await bb?.close();
  bb = undefined;
});

describe("a thread at rest that waits on a person", () => {
  it("is not compacted while a question waits, and is once it has been answered", async () => {
    // Every answer is large enough: what holds the compaction off is the question alone.
    bb = await deployment({
      AGENTS_IDLE_COMPACT_TOKENS: "1",
      AGENTS_IDLE_COMPACT_MS: String(AFTER_MS),
    });
    const faux = bb.platform.models.faux!;
    faux.models[0].promptCache = { short: 300, long: 3600 };
    faux.models[0].contextWindow = 1_000_000;
    let summaries = 0;
    const step = (context: ModelContext) => {
      const last = context.messages.at(-1);
      const said = JSON.stringify(last);
      if (said.includes("Write a checkpoint")) {
        summaries++;
        return fauxAssistantMessage(SUMMARY);
      }
      if (context.systemPrompt !== undefined)
        return fauxAssistantMessage("A title");
      if (last?.role === "toolResult") return fauxAssistantMessage("Asked.");
      if (said.includes("second second")) {
        return fauxAssistantMessage(
          [
            fauxToolCall("ask_user", {
              question: "Which one?",
              choices: ["A", "B"],
            }),
          ],
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage("Answered.");
    };
    faux.setResponses(Array.from({ length: 100 }, () => step));
    const state = (threadId: string) =>
      bb!.api<ThreadState>(
        "sawyer",
        "GET",
        `/api/v1/threads/${threadId}/state`,
      );

    const thread = await newThread(bb, "sawyer", {
      text: words(25_000, "first"),
    });
    await until(
      () => state(thread.id),
      (found) => !found.busy && found.messages.at(-1)?.role === "assistant",
    );
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: words(25_000, "second"),
      requestId: "second",
    });
    const waiting = await until(
      () => state(thread.id),
      (found) => !found.busy && found.requests.length > 0,
    );
    expect(waiting.status).toBe("waiting");
    // Looked at, and left: it waits on a person.
    await sleep(AFTER_MS * 3);
    expect(summaries).toBe(0);
    expect(compacted(await state(thread.id))).toBe(false);

    const answered = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/ask/${thread.id}/requests/${waiting.requests[0]!.id}`,
      { action: "0" },
    );
    expect(answered.status).toBe(200);
    // Its answer gives the agent a turn, whose answer sets the look again.
    const done = await until(() => state(thread.id), compacted);
    expect(done.requests).toEqual([]);
    expect(summaries).toBe(1);
  }, 60_000);
});

describe("a settled thread", () => {
  it("is not compacted while settled, and is once someone writes in it again", async () => {
    bb = await deployment({
      AGENTS_IDLE_COMPACT_TOKENS: "1",
      AGENTS_IDLE_COMPACT_MS: String(AFTER_MS),
    });
    const faux = bb.platform.models.faux!;
    faux.models[0].promptCache = { short: 300, long: 3600 };
    faux.models[0].contextWindow = 1_000_000;
    let summaries = 0;
    const step = (context: ModelContext) => {
      const said = JSON.stringify(context.messages.at(-1));
      if (said.includes("Write a checkpoint")) {
        summaries++;
        return fauxAssistantMessage(SUMMARY);
      }
      if (context.systemPrompt !== undefined)
        return fauxAssistantMessage("A title");
      return fauxAssistantMessage("Answered.");
    };
    faux.setResponses(Array.from({ length: 100 }, () => step));
    const state = (threadId: string) =>
      bb!.api<ThreadState>(
        "sawyer",
        "GET",
        `/api/v1/threads/${threadId}/state`,
      );

    const answered = (threadId: string) =>
      until(
        () => state(threadId),
        (found) => !found.busy && found.messages.at(-1)?.role === "assistant",
      );
    const thread = await newThread(bb, "sawyer", {
      text: words(25_000, "first"),
    });
    await answered(thread.id);
    // Settled by its owner as its second message is answered, before the look comes round.
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: words(25_000, "second"),
      requestId: "second",
    });
    await answered(thread.id);
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/settle`, {
      settled: true,
    });
    await sleep(AFTER_MS * 3);
    expect(summaries).toBe(0);
    expect(compacted(await state(thread.id))).toBe(false);

    // Writing in it brings it back from settled; the answer sets the look again.
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: words(25_000, "third"),
      requestId: "third",
    });
    await until(() => state(thread.id), compacted);
    expect(summaries).toBe(1);
  }, 60_000);
});
