import { createDeferredPromise } from "@bb/test-helpers";
import * as v from "valibot";
import { expect, it } from "vitest";
import { definePlugin, testFactory } from "../../next.js";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "../index.js";

it("uses the owner registration, permits partial selections and rejects stale registration", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "guide",
    agentSkillIds: ["notes"],
  });
  let late: (() => void) | undefined;
  await testFactory(
    definePlugin({
      inject: ["agent/configure", "agent/instructions"],
      apply(ctx) {
        expect(ctx).not.toHaveProperty("agents");
        expect(ctx).not.toHaveProperty("legacy");
        expect(() =>
          Reflect.apply(ctx.on, ctx, ["agent/workspaceSources", () => null]),
        ).toThrow(/Missing event dependency/);
        late = () => ctx.on("agent/configure", () => ({}));
        ctx.on("agent/configure", ({ environment }) =>
          environment ? { skills: ["notes"] } : {},
        );
        ctx.on("agent/instructions", ({ projectId }) => projectId);
      },
    }),
  )(bb);
  if (!late) throw new Error("Missing callback");
  expect(late).toThrow(/registration closed/);
  expect(() => bb.agents.configure(() => ({ tools: [], skills: [] }))).toThrow(
    "already registered",
  );
  expect(() => bb.agents.contributeInstructions(() => null)).toThrow(
    "already registered",
  );
  expect(
    harness.registrations.instructionProvider?.({
      threadId: "t",
      projectId: "p",
    }),
  ).toBe("p");
  const session = makePluginAgentConfigurationContext();
  expect(
    harness.registrations.agentConfigurationProvider?.({
      ...session,
      pluginMetadata: {},
      environment: null,
    }),
  ).toMatchObject({ tools: [], skills: [] });
  await harness.dispose();
  expect(late).toThrow();
});

it("awaits workspace sources and rejects results from a retired owner", async () => {
  const { bb, harness } = createFakePluginHost();
  const held = createDeferredPromise<void>();
  await testFactory(
    definePlugin({
      inject: ["agent/workspaceSources"],
      apply(ctx) {
        ctx.on("agent/workspaceSources", async ({ session, workspacePath }) => {
          if (session) await held.promise;
          return {
            skillRoots: [
              { folderPath: workspacePath, relativePath: ".agents/skills" },
            ],
          };
        });
      },
    }),
  )(bb);
  expect(() =>
    bb.agents.experimental_contributeWorkspaceSources(() => null),
  ).toThrow("already registered");
  const ask = harness.registrations.experimental_workspaceSourcesProvider!;
  const workspace = {
    hostId: "host",
    projectId: "project",
    environmentId: null,
    workspacePath: "/repo",
    additionalWorkspaceFolders: [],
  };
  await expect(ask({ ...workspace, session: null })).resolves.toEqual({
    skillRoots: [{ folderPath: "/repo", relativePath: ".agents/skills" }],
  });
  const pending = ask({
    ...workspace,
    environmentId: "env",
    session: { threadId: "thread", providerId: "provider" },
  });
  await harness.dispose();
  expect(
    harness.registrations.experimental_workspaceSourcesProvider,
  ).toBeNull();
  held.resolve();
  await expect(pending).rejects.toThrow();
});

it("exports the input shape, validates defaults and cancels calls by invocation and generation", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "notes" });
  const calls: AbortSignal[] = [];
  await testFactory(
    definePlugin({
      inject: ["agents"],
      apply(ctx) {
        ctx.agents.tool({
          name: "note",
          description: "Read a note",
          input: v.strictObject({
            title: v.string(),
            limit: v.optional(v.number(), 10),
          }),
          execute({ title, limit }, call) {
            calls.push(call.signal);
            return title + ":" + limit.toFixed(0) + ":" + call.projectId;
          },
        });
      },
    }),
  )(bb);
  expect(harness.registrations.agentTools[0]?.inputSchema).toMatchObject({
    type: "object",
    required: ["title"],
    properties: { title: { type: "string" } },
  });
  const run = harness.behavior.callAgentTool;
  await expect(run("note", { title: 4 })).rejects.toThrow("Invalid arguments");
  expect(calls).toHaveLength(0);
  const controller = new AbortController();
  expect(
    await run(
      "note",
      { title: "a" },
      { projectId: "p", signal: controller.signal },
    ),
  ).toBe("a:10:p");
  await run("note", { title: "b" });
  controller.abort();
  expect(calls.map((s) => s.aborted)).toEqual([true, false]);
  await expect(
    run("note", { title: "c" }, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  expect(calls.map((s) => s.aborted)).toEqual([true, true]);
});

it("stops between asynchronous validation and execution and rejects non-discoverable inputs", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "deferred" });
  const controller = new AbortController();
  let executed = false;
  await testFactory(
    definePlugin({
      inject: ["agents"],
      apply(ctx) {
        const name = "deferred";
        const description = "Deferred parser";
        const execute = () => {
          executed = true;
          return "called";
        };
        const standard = {
          version: 1 as const,
          vendor: "test",
          async validate() {
            controller.abort();
            return { value: {} };
          },
        };
        expect(() =>
          ctx.agents.tool({
            name,
            description,
            execute,
            input: { "~standard": standard },
          }),
        ).toThrow(/JSON Schema/);
        const schema = () => ({ type: "object" });
        ctx.agents.tool({
          name,
          description,
          execute,
          input: {
            "~standard": {
              ...standard,
              jsonSchema: { input: schema, output: schema },
            },
          },
        });
      },
    }),
  )(bb);
  await expect(
    harness.behavior.callAgentTool(
      "deferred",
      {},
      { signal: controller.signal },
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(executed).toBe(false);
  await harness.dispose();
});

it("owns dynamic tool listings and MCP servers and aborts retained calls", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "dynamic" });
  let lifetime: AbortSignal | undefined;
  await testFactory(
    definePlugin({
      inject: ["agents", "agent/mcpServers"],
      apply(ctx) {
        ctx.on("agent/mcpServers", ({ project }) =>
          project.id === "p"
            ? [{ name: "news", url: "https://example.com/mcp" }]
            : null,
        );
        expect(ctx.agents).not.toHaveProperty("configure");
        expect(ctx.agents).not.toHaveProperty("mcpServers");
        ctx.agents.toolSource({
          list({ project }) {
            return project.id === "p"
              ? {
                  tools: [
                    {
                      name: "headlines",
                      description: "Read headlines",
                      inputSchema: { type: "object", properties: {} },
                    },
                  ],
                }
              : null;
          },
          execute(name, input, call) {
            lifetime = call.signal;
            return name + ":" + call.projectId;
          },
        });
      },
    }),
  )(bb);
  const session = makePluginAgentConfigurationContext({ project: { id: "p" } });
  const other = makePluginAgentConfigurationContext({ project: { id: "q" } });
  const { behavior } = harness;
  expect(await behavior.experimental_resolveMcpServers(other)).toEqual([]);
  expect(await behavior.experimental_resolveMcpServers(session)).toMatchObject([
    { name: "news", url: "https://example.com/mcp" },
  ]);
  expect((await behavior.experimental_resolveToolSource(other)).tools).toEqual(
    [],
  );
  expect(
    (await behavior.experimental_resolveToolSource(session)).tools,
  ).toMatchObject([{ name: "headlines" }]);
  expect(
    await behavior.callAgentTool("headlines", {}, { projectId: "p" }),
  ).toBe("headlines:p");
  expect(lifetime?.aborted).toBe(false);
  await harness.dispose();
  expect(lifetime?.aborted).toBe(true);
});

it("removes one-shot selections before invocation and restores the owner's default skills", async () => {
  const { bb, harness } = createFakePluginHost({ agentSkillIds: ["default"] });
  await testFactory(
    definePlugin({
      inject: ["agent/configure", "agent/instructions"],
      apply(ctx) {
        const off = ctx.on("agent/instructions", () => "first");
        off();
        bb.agents.contributeInstructions(() => "replacement");
        off();
        ctx.once("agent/configure", () => {
          expect(harness.registrations.agentConfigurationProvider).toBeNull();
          return { skills: [] };
        });
      },
    }),
  )(bb);
  expect(
    harness.registrations.instructionProvider?.({
      threadId: "t",
      projectId: "p",
    }),
  ).toBe("replacement");
  const call = () =>
    harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext(),
    );
  expect((await call()).skills).toEqual([]);
  expect((await call()).skills).toEqual(["default"]);
  await harness.dispose();
});
