import { testFactory } from "@get-bb/plugin-sdk/next";
import { serve } from "@hono/node-server";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import entry, { EXPERIMENT_KEY } from "./server.js";
const plugin = testFactory(entry);
import { mentionId } from "./skill-tools.js";
import { createFakeServer } from "./testing/fake-server.js";
import type { FakeServer } from "./testing/fake-server.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const THREAD = { threadId: "thr_s1", projectId: "proj_s" };
const WORKFLOW = "skill://docs/git-workflow/SKILL.md";
const REFUNDS = "skill://docs/billing/refunds/SKILL.md";

async function listen(
  mode: "modern" | "legacy",
): Promise<{ url: string; fake: FakeServer }> {
  const fake = createFakeServer({ mode, name: "docs", skills: true });
  const server = serve({
    fetch: (request) => fake.fetch(request),
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(async () => {
    await fake.close();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = z.custom<AddressInfo>().parse(server.address());
  return { url: `http://127.0.0.1:${port}/mcp`, fake };
}

async function load(mode: "modern" | "legacy" = "modern") {
  const { url, fake } = await listen(mode);
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
    agentSkillIds: ["mcp-gateway"],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  await plugin(host.bb);
  await host.harness.behavior.runCli(["add", url, "--name", "Docs"]);
  const tool = (name: string, input: unknown, threadId = THREAD.threadId) =>
    host.harness.behavior.callAgentTool(name, input, {
      threadId,
      projectId: THREAD.projectId,
    });
  return { host, fake, tool };
}

const listedSchema = z.object({
  skills: z.array(z.object({ skill: z.string(), name: z.string() })),
});

function text(result: unknown): string {
  if (typeof result === "string") return result;
  return z
    .object({ content: z.array(z.object({ text: z.string() })) })
    .parse(result)
    .content.map((part) => part.text)
    .join("\n");
}

describe("connection skills for agents", () => {
  it.each(["modern", "legacy"] as const)(
    "lists a %s server's skills and loads one without a card, saying where its instructions come from",
    async (mode) => {
      const { host, tool } = await load(mode);
      const listed = listedSchema.parse(
        JSON.parse(text(await tool("bb_mcp_list_skills", {}))),
      );
      expect(listed.skills.map((skill) => skill.skill)).toEqual([
        REFUNDS,
        WORKFLOW,
      ]);

      const loaded = text(await tool("bb_mcp_load_skill", { skill: WORKFLOW }));
      expect(host.harness.inspection.pendingInteractions).toEqual([]);
      expect(loaded).toContain(
        'Skill "git-workflow" from the MCP connection docs (Docs)',
      );
      expect(loaded).toContain("not from the person or bb");
      expect(loaded).toContain("references/GUIDE.md");
      expect(loaded).toContain("# Git workflow");

      expect(
        text(
          await tool("bb_mcp_read_skill_file", {
            skill: WORKFLOW,
            file: "references/GUIDE.md",
          }),
        ),
      ).toBe("Branch from main on docs.\n");
      expect(
        await tool("bb_mcp_read_skill_file", {
          skill: WORKFLOW,
          file: "references/OTHER.md",
        }),
      ).toMatchObject({ isError: true });
      expect(
        await tool(
          "bb_mcp_read_skill_file",
          { skill: WORKFLOW, file: "references/GUIDE.md" },
          "thr_other",
        ),
      ).toMatchObject({ isError: true });
    },
  );

  it("refuses a changed file until the skill is loaded again", async () => {
    const { tool, fake } = await load();
    await tool("bb_mcp_load_skill", { skill: WORKFLOW });
    await fake.setSkillFile(
      "git-workflow/references/GUIDE.md",
      "Branch from develop.\n",
    );
    expect(
      text(
        await tool("bb_mcp_read_skill_file", {
          skill: WORKFLOW,
          file: "references/GUIDE.md",
        }),
      ),
    ).toContain("changed since the skill was loaded");
    expect(
      text(await tool("bb_mcp_load_skill", { skill: WORKFLOW })),
    ).toContain("# Git workflow");
    expect(
      text(
        await tool("bb_mcp_read_skill_file", {
          skill: WORKFLOW,
          file: "references/GUIDE.md",
        }),
      ),
    ).toBe("Branch from develop.\n");
  });

  it("says a skill's allowed-tools are not granted, and refuses an address that names no connection", async () => {
    const { tool } = await load();
    expect(text(await tool("bb_mcp_load_skill", { skill: REFUNDS }))).toContain(
      "Its allowed-tools are not granted",
    );
    expect(
      await tool("bb_mcp_load_skill", {
        skill: "skill://git-workflow/SKILL.md",
      }),
    ).toMatchObject({ isError: true });
  });

  it("lists a connection's skills by RPC and CLI, and none once the connection is removed", async () => {
    const { host } = await load();
    const rpc = host.harness.behavior.callRpc;
    expect(await rpc("skills.list", { connection: "docs" })).toEqual({
      skills: [
        {
          uri: "skill://billing/refunds/SKILL.md",
          name: "refunds",
          description: expect.any(String),
          files: expect.any(Number),
        },
        {
          uri: "skill://git-workflow/SKILL.md",
          name: "git-workflow",
          description: "Follow the Git conventions of docs.",
          files: 2,
        },
      ],
      error: null,
    });
    const listed = await host.harness.behavior.runCli(["skills", "docs"]);
    expect(listed.stdout).toContain(
      `${WORKFLOW}  Follow the Git conventions of docs.`,
    );
    await host.harness.behavior.runCli(["remove", "docs"]);
    await expect(rpc("skills.list", { connection: "docs" })).rejects.toThrow();
  });

  it("keeps the thread instructions the same once bb has seen a connection's skills", async () => {
    const { host } = await load();
    const context = makePluginAgentConfigurationContext({
      thread: { id: THREAD.threadId },
      project: { id: THREAD.projectId },
    });
    const instructions = async (): Promise<string> =>
      (await host.harness.behavior.resolveAgentConfiguration(context))
        .instructions ?? "";
    const first = await instructions();
    expect(first).toContain(
      "Some serve skills: bb_mcp_list_skills lists them; load one with bb_mcp_load_skill before its kind of task.",
    );
    expect(
      await host.harness.behavior.callRpc("skills.list", {
        connection: "docs",
      }),
    ).toMatchObject({
      skills: [{ name: "refunds" }, { name: "git-workflow" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await instructions()).toBe(first);
  });

  it("lets the person attach a skill with $", async () => {
    const { host } = await load();
    const provider = host.harness.registrations.mentionProviders.find(
      (candidate) => candidate.id === "mcp-skills",
    );
    if (provider === undefined) throw new Error("no mention provider");
    expect(provider.triggers).toEqual(["$"]);
    const items = await provider.search({
      trigger: "$",
      query: "git",
      projectId: THREAD.projectId,
      threadId: THREAD.threadId,
      experimental_signal: new AbortController().signal,
    });
    expect(items[0]).toMatchObject({
      title: "git-workflow",
      subtitle: "docs · Follow the Git conventions of docs.",
    });
    const id = items[0]?.id ?? "";
    expect(id).toBe(mentionId({ ...THREAD, skill: WORKFLOW }));
    const resolved = await provider.resolve(id);
    expect(resolved.context).toContain("# Git workflow");
    expect(host.harness.inspection.pendingInteractions).toEqual([]);
  });
});
