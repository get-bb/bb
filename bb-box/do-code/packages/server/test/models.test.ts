import { describe, expect, it } from "vitest";
import { createDeploymentModels, echoUsage } from "../src/models.ts";

type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

/** Ask the echo model once, as a thread does: the whole conversation, under the thread's name. */
async function ask(
  deployment: ReturnType<typeof createDeploymentModels>,
  sessionId: string,
  said: string[],
): Promise<Usage> {
  const model = deployment.models.getModel("echo", "echo-1")!;
  const messages = said.map((text, index) =>
    index % 2 === 0
      ? { role: "user", content: text, timestamp: 0 }
      : { role: "assistant", content: [{ type: "text", text }], timestamp: 0 },
  );
  const stream = deployment.models.streamSimple(model, { messages } as never, {
    sessionId,
  });
  const partials: Usage[] = [];
  for await (const event of stream) {
    if ("partial" in event) partials.push(event.partial.usage);
  }
  const answer = await stream.result();
  // What is said while the answer is written is what is said at its end.
  for (const usage of partials) expect(usage).toEqual(answer.usage);
  return answer.usage;
}

/** The echo model's prompt: each message as `role:text`, joined with blank lines. */
const promptTokens = (parts: string[]) =>
  Math.ceil(parts.join("\n\n").length / 4);
const tokensIn = (usage: Usage) =>
  usage.input + usage.cacheRead + usage.cacheWrite;

describe("the echo model's usage", () => {
  it("counts a request's prompt once: four characters a token, the whole conversation", async () => {
    const deployment = createDeploymentModels({});

    // A thread's first request. Nothing of it was seen before: all of it is new.
    const first = await ask(deployment, "thread-1", [
      "hello there, echo model",
    ]);
    const prompt = promptTokens(["user:hello there, echo model"]);
    expect(prompt).toBe(7);
    expect(first).toMatchObject({ input: 0, cacheRead: 0, cacheWrite: prompt });
    expect(tokensIn(first)).toBe(prompt);

    // The next request carries the conversation again, and is counted for all of it again:
    // what the last request held is read from the cache, and only the rest is new.
    const reply = "You said: hello there, echo model";
    const second = await ask(deployment, "thread-1", [
      "hello there, echo model",
      reply,
      "more",
    ]);
    const whole = promptTokens([
      "user:hello there, echo model",
      `assistant:${reply}`,
      "user:more",
    ]);
    expect(second.cacheRead).toBe(prompt);
    expect(second.input).toBe(0);
    // Each part is rounded up by itself, so the sum is the prompt or one token more.
    expect(tokensIn(second) - whole).toBeGreaterThanOrEqual(0);
    expect(tokensIn(second) - whole).toBeLessThanOrEqual(1);

    // Another thread shares nothing with the first: its first request is all new again.
    const other = await ask(deployment, "thread-2", [
      "hello there, echo model",
    ]);
    expect(other).toMatchObject({ input: 0, cacheRead: 0, cacheWrite: prompt });
  });

  it("takes what the provider counted as both new and input out of input", () => {
    const usage = (input: number, cacheRead: number, cacheWrite: number) => ({
      input,
      output: 5,
      cacheRead,
      cacheWrite,
      totalTokens: input + 5 + cacheRead + cacheWrite,
    });
    // A first request of 10,428 tokens, as the provider says it: twice.
    expect(echoUsage(usage(10_428, 0, 10_428))).toEqual({
      input: 0,
      output: 5,
      cacheRead: 0,
      cacheWrite: 10_428,
      totalTokens: 10_433,
    });
    // A later one: 10,428 seen before and 51 new, which were input as well.
    expect(echoUsage(usage(51, 10_428, 51))).toEqual({
      input: 0,
      output: 5,
      cacheRead: 10_428,
      cacheWrite: 51,
      totalTokens: 10_484,
    });
    // With no cache kept there is nothing counted twice, and nothing is taken away.
    expect(echoUsage(usage(10_428, 0, 0)).input).toBe(10_428);
  });
});
