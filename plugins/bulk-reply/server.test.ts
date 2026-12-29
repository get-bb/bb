import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";

async function setup(failing: ReadonlySet<string> = new Set()) {
  const sent: { threadId: string; mode: string; text: string }[] = [];
  const fake = createFakePluginHost({
    pluginId: "bulk-reply",
    sdk: {
      threads: {
        send: async (args) => {
          if (failing.has(args.threadId)) {
            throw new Error("Thread is archived");
          }
          const [first] = args.input;
          sent.push({
            threadId: args.threadId,
            mode: args.mode,
            text: first?.type === "text" ? first.text : "",
          });
          return { ok: true, delivery: "sent", messageSequence: 1 };
        },
      },
    },
  });
  await startPlugin(plugin, { bb: fake.bb });
  return { harness: fake.harness, sent };
}

describe("bulk-reply send", () => {
  it("sends the message to each thread once, in order", async () => {
    const { harness, sent } = await setup();
    const result = await harness.behavior.runCli([
      "send",
      "Check CI",
      "--thread",
      "thr_a",
      "--thread",
      "thr_b",
      "--thread",
      "thr_a",
      "--mode",
      "steer-if-active",
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      results: [
        { threadId: "thr_a", delivery: "sent" },
        { threadId: "thr_b", delivery: "sent" },
      ],
    });
    expect(sent).toEqual([
      { threadId: "thr_a", mode: "steer-if-active", text: "Check CI" },
      { threadId: "thr_b", mode: "steer-if-active", text: "Check CI" },
    ]);
  });

  it("stops at the first failure and names the threads already sent to", async () => {
    const { harness, sent } = await setup(new Set(["thr_b"]));
    const result = await harness.behavior.runCli([
      "send",
      "Check CI",
      "--thread",
      "thr_a",
      "--thread",
      "thr_b",
      "--thread",
      "thr_c",
    ]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Failed to send to thr_b");
    expect(result.stderr).toContain("Already sent to thr_a");
    expect(sent.map((entry) => entry.threadId)).toEqual(["thr_a"]);
  });
});
