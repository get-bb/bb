import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import type { Model } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPACT_AT_TOKENS,
  largeWindowOverrides,
  reserveFor,
} from "../src/thread/compact-at.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

describe("where a thread is compacted while it works", () => {
  it("is at 400,000 tokens on a window of 1M or more, and near the window on a smaller one", () => {
    expect(reserveFor(1_000_000)).toBe(600_000);
    expect(reserveFor(1_048_576)! + COMPACT_AT_TOKENS).toBe(1_048_576);
    expect(reserveFor(2_000_000)).toBe(1_600_000);
    expect(reserveFor(999_999)).toBeUndefined();
    expect(reserveFor(200_000)).toBeUndefined();
  });

  it("is looked up by provider/model, where the model id may itself have a slash", () => {
    const windows: Record<string, number> = {
      "anthropic/claude-opus-5": 1_000_000,
      "openrouter/anthropic/claude-sonnet-5.5": 1_000_000,
      "openai/gpt-5.1": 400_000,
    };
    const models = {
      getModel: (provider: string, id: string) => {
        const contextWindow = windows[`${provider}/${id}`];
        return contextWindow === undefined
          ? undefined
          : ({ contextWindow } as Model<string>);
      },
    } as Models;
    const overrides = largeWindowOverrides(() => models);
    expect(overrides["anthropic/claude-opus-5"]).toEqual({
      reserveTokens: 600_000,
    });
    expect(overrides["openrouter/anthropic/claude-sonnet-5.5"]).toEqual({
      reserveTokens: 600_000,
    });
    expect(overrides["openai/gpt-5.1"]).toBeUndefined();
    expect(overrides["nobody/nothing"]).toBeUndefined();
    expect(overrides["no-slash"]).toBeUndefined();
  });
});

let bb: TestDeployment | undefined;
afterEach(async () => {
  await bb?.close();
  bb = undefined;
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(
  look: () => Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  const end = Date.now() + 30_000;
  let value = await look();
  while (!done(value)) {
    if (Date.now() > end)
      throw new Error(
        `Waited too long: ${JSON.stringify(value).slice(0, 1000)}`,
      );
    await sleep(50);
    value = await look();
  }
  return value;
}

/** Text of about `tokens` tokens, as the scripted model counts them (four characters each). */
const words = (tokens: number, word: string) =>
  `${word} `.repeat(Math.round((tokens * 4) / (word.length + 1)));

const compacted = (found: ThreadState) =>
  found.messages.some((message) =>
    message.parts.some(
      (part) => part.type === "notice" && part.kind === "compaction",
    ),
  );

/**
 * A thread on a model of `contextWindow` sent nine messages of 47,000 tokens each (a message is
 * held to 200,000 characters): its last request would carry some 425,000. Whether it was
 * compacted on the way, once it has come to rest.
 */
async function nineLongMessages(contextWindow: number): Promise<ThreadState> {
  bb = await createTestDeployment({
    dataDir: mkdtempSync(join(tmpdir(), "agents-compact-at-")),
    // Only pi-durable's own threshold, not the compaction of a thread at rest.
    env: { AGENTS_IDLE_COMPACT_TOKENS: "0" },
  });
  const faux = bb.platform.models.faux!;
  faux.models[0].contextWindow = contextWindow;
  faux.setResponses(
    Array.from({ length: 40 }, () =>
      fauxAssistantMessage("## Goal\nAnswered."),
    ),
  );
  await bb.person("sawyer");
  const said = [
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
  ];
  const thread = await bb.api<ThreadSummary>(
    "sawyer",
    "POST",
    "/api/v1/threads",
    {
      text: words(47_000, said[0]!),
    },
  );
  const state = () =>
    bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`);
  const answered = (word: string) => (found: ThreadState) => {
    const asked = found.messages.findIndex((message) =>
      JSON.stringify(message.parts).includes(`${word} ${word}`),
    );
    const last = found.messages.at(-1);
    return (
      !found.busy &&
      asked >= 0 &&
      found.messages.length - 1 > asked &&
      last?.role === "assistant" &&
      last.status === "done"
    );
  };
  let found = await until(state, answered(said[0]!));
  for (const word of said.slice(1)) {
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: words(47_000, word),
      requestId: crypto.randomUUID(),
    });
    found = await until(state, answered(word));
  }
  return found;
}

describe("a thread at work on a large window", () => {
  it("is compacted once it passes 400,000 tokens on a 1M window", async () => {
    const done = await nineLongMessages(1_000_000);
    expect(compacted(done)).toBe(true);
    expect(JSON.stringify(done.messages)).not.toContain("one one");
  }, 90_000);

  it("is not on a window under 1M that it still fits in", async () => {
    const done = await nineLongMessages(900_000);
    expect(compacted(done)).toBe(false);
    expect(JSON.stringify(done.messages)).toContain("one one");
  }, 90_000);
});
