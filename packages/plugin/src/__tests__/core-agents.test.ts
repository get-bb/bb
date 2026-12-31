import { expect, it } from "vitest";
import { z } from "zod";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  startPlugin,
} from "../bb-only/testing/index.js";
import { Agents } from "../index.js";
import { definePlugin } from "../server.js";
import { startWith } from "./core-calls.js";

const thread = { threadId: "t", projectId: "p" };

it("describes a tool's input, checks it, and ends a call with its caller or the plugin", async () => {
  const calls: AbortSignal[] = [];
  const { ctx, harness, stop } = await startWith([Agents]);
  ctx.agents.tool({
    name: "note",
    description: "Read a note",
    alwaysListed: true,
    input: z.strictObject({
      title: z.string(),
      limit: z.number().default(10),
    }),
    execute({ title, limit }, call) {
      calls.push(call.signal);
      return `${title}:${limit}:${call.projectId}`;
    },
  });
  expect(harness.registrations.agentTools[0]?.inputSchema).toMatchObject({
    type: "object",
    required: ["title"],
    properties: { title: { type: "string" } },
  });
  const run = harness.behavior.callAgentTool;
  await expect(run("note", { title: 4 })).rejects.toThrow(
    "Invalid arguments for tool note",
  );
  expect(calls).toEqual([]);
  const caller = new AbortController();
  const { signal } = caller;
  expect(await run("note", { title: "a" }, { projectId: "p", signal })).toBe(
    "a:10:p",
  );
  await run("note", { title: "b" });
  caller.abort();
  expect(calls.map(({ aborted }) => aborted)).toEqual([true, false]);
  const aborted = { name: "AbortError" };
  await expect(run("note", { title: "c" }, { signal })).rejects.toMatchObject(
    aborted,
  );
  await stop();
  expect(calls.map(({ aborted }) => aborted)).toEqual([true, true]);
  await expect(run("note", { title: "d" })).rejects.toMatchObject(aborted);
  expect(calls).toHaveLength(2);
});

it("does not run a tool whose caller left while its input was checked", async () => {
  const caller = new AbortController();
  const { ctx, harness } = await startWith([Agents]);
  let ran = false;
  const standard = {
    version: 1 as const,
    vendor: "test",
    async validate() {
      caller.abort();
      return { value: {} };
    },
  };
  const tool = {
    name: "slow",
    description: "Slow to check",
    execute() {
      ran = true;
      return "called";
    },
  };
  expect(() =>
    ctx.agents.tool({ ...tool, input: { "~standard": standard } }),
  ).toThrow("JSON Schema");
  expect(() => Reflect.apply(ctx.agents.tool, null, [tool])).toThrow(
    "Standard Schema",
  );
  const json = () => ({ type: "object" });
  ctx.agents.tool({
    ...tool,
    input: {
      "~standard": { ...standard, jsonSchema: { input: json, output: json } },
    },
  });
  await expect(
    harness.behavior.callAgentTool("slow", {}, { signal: caller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(ran).toBe(false);
});

it("lists tools and MCP servers for each session, and ends their calls with the plugin", async () => {
  const { bb, harness } = createFakePluginHost();
  let call: AbortSignal | undefined;
  const plugin = await startPlugin(
    definePlugin({
      inject: [Agents],
      apply(ctx) {
        ctx.on("agents/mcpServers", ({ project }) =>
          project.id === "p"
            ? [{ name: "news", url: "https://example.com/mcp" }]
            : null,
        );
        expect(() =>
          Reflect.apply(ctx.agents.toolSource, null, [{ list: () => null }]),
        ).toThrow("list and execute");
        ctx.agents.toolSource({
          list: ({ project }) =>
            project.id === "p"
              ? {
                  tools: [
                    {
                      name: "headlines",
                      description: "Read headlines",
                      inputSchema: { type: "object", properties: {} },
                    },
                  ],
                }
              : null,
          execute(name, _input, { projectId, signal }) {
            call = signal;
            return `${name}:${projectId}`;
          },
        });
      },
    }),
    { bb },
  );
  const { behavior } = harness;
  const session = (id: string) =>
    makePluginAgentConfigurationContext({ project: { id } });
  const servers = (id: string) =>
    behavior.experimental_resolveMcpServers(session(id));
  const tools = async (id: string) =>
    (await behavior.experimental_resolveToolSource(session(id))).tools;
  const run = () => behavior.callAgentTool("headlines", {}, { projectId: "p" });
  expect(await servers("q")).toEqual([]);
  expect(await servers("p")).toMatchObject([
    { name: "news", url: "https://example.com/mcp" },
  ]);
  expect(await tools("q")).toEqual([]);
  expect(await tools("p")).toMatchObject([{ name: "headlines" }]);
  expect(await run()).toBe("headlines:p");
  expect(call?.aborted).toBe(false);
  await plugin.stop();
  expect(call?.aborted).toBe(true);
  await expect(run()).rejects.toMatchObject({ name: "AbortError" });
  expect(await tools("p")).toEqual([]);
  expect(await servers("p")).toEqual([]);
});

it("chooses skills and instructions in the one place that V1 uses too", async () => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: ["notes"] });
  let late: (() => void) | undefined;
  const plugin = await startPlugin(
    definePlugin({
      inject: [Agents],
      apply(ctx) {
        late = () => void ctx.on("agents/configure", () => ({}));
        ctx.on("agents/configure", ({ environment }) =>
          environment ? { skills: ["notes"] } : {},
        );
        ctx.on("agents/instructions", ({ projectId }) => projectId);
      },
    }),
    { bb },
  );
  expect(late).toThrow("registration closed");
  expect(() => bb.agents.configure(() => ({ tools: [], skills: [] }))).toThrow(
    "already registered",
  );
  expect(() => bb.agents.contributeInstructions(() => null)).toThrow(
    "already registered",
  );
  const instructions = harness.registrations.instructionProvider!;
  expect(instructions(thread)).toBe("p");
  const context = makePluginAgentConfigurationContext();
  const choose = (given = context) =>
    harness.behavior.resolveAgentConfiguration(given);
  expect((await choose()).skills).toEqual(["notes"]);
  expect(await choose({ ...context, environment: null })).toEqual({
    tools: [],
    skills: [],
    instructions: null,
  });
  await plugin.stop();
  expect(late).toThrow("after this version stopped");
  expect(() => instructions(thread)).toThrow();
  expect(harness.registrations.agentConfigurationProvider).toBeNull();
  expect(harness.registrations.instructionProvider).toBeNull();
});

it("gives the place back when a listener is removed or ran once", async () => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: ["default"] });
  await startPlugin(
    definePlugin({
      inject: [Agents],
      apply(ctx) {
        const off = ctx.on("agents/instructions", () => "first");
        off();
        bb.agents.contributeInstructions(() => "replacement");
        off();
        ctx.once("agents/configure", () => {
          expect(harness.registrations.agentConfigurationProvider).toBeNull();
          return { skills: [] };
        });
      },
    }),
    { bb },
  );
  expect(harness.registrations.instructionProvider?.(thread)).toBe(
    "replacement",
  );
  const skills = async () =>
    (
      await harness.behavior.resolveAgentConfiguration(
        makePluginAgentConfigurationContext(),
      )
    ).skills;
  expect(await skills()).toEqual([]);
  expect(await skills()).toEqual(["default"]);
});
