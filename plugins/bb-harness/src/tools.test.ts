import type { ToolRegistration } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { asAgentOf } from "./tools.js";

const echo = {
  name: "echo",
  execute: async (args: unknown) => ({ output: [], structuredOutput: args }),
} as unknown as ToolRegistration;
const api = { conversationId: "c1" } as never;

it("runs a tool with the rights of its thread's agent", async () => {
  const acted: unknown[] = [];
  const tool = asAgentOf(
    async () => "thr_1",
    async (who, run) => {
      acted.push(who);
      return run();
    },
    echo,
  );
  expect(await tool.execute({ a: 1 } as never, api, {} as never)).toMatchObject(
    { structuredOutput: { a: 1 } },
  );
  expect(acted).toEqual([{ thread: "thr_1" }]);
});

it("runs nothing for a conversation of no thread", async () => {
  const tool = asAgentOf(
    async () => undefined,
    async (_who, run) => run(),
    echo,
  );
  await expect(tool.execute({} as never, api, {} as never)).rejects.toThrow(
    "no thread",
  );
});
