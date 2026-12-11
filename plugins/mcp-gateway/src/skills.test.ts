import { serve } from "@hono/node-server";
import type { JsonValue } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema } from "./cards.js";
import plugin, { EXPERIMENT_KEY } from "./server.js";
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
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => []);
  plugin(host.bb);
  await host.harness.behavior.runCli(["add", url, "--name", "Docs"]);
  const tool = (name: string, input: unknown, threadId = THREAD.threadId) =>
    host.harness.behavior.callAgentTool(name, input, {
      threadId,
      projectId: THREAD.projectId,
    });
  const card = async () => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const entry = host.harness.inspection.pendingInteractions.find(
        (candidate) => candidate.rendererId === "approval",
      );
      if (entry !== undefined) {
        return { entry, payload: approvalPayloadSchema.parse(entry.payload) };
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("no approval card");
  };
  const answer = (
    found: Awaited<ReturnType<typeof card>>,
    decision: "approve" | "decline",
  ): void => {
    const value: JsonValue =
      decision === "approve"
        ? {
            decision,
            proposalId: found.payload.proposalId,
            digest: found.payload.digest,
          }
        : { decision, proposalId: found.payload.proposalId };
    host.harness.behavior.submitInteraction(found.entry.id, value);
  };
  return { host, fake, tool, card, answer };
}

const listedSchema = z.object({
  skills: z.array(
    z.object({ skill: z.string(), name: z.string(), approved: z.boolean() }),
  ),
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
    "lists a %s server's skills and loads one only after the person approves it",
    async (mode) => {
      const { tool, card, answer } = await load(mode);
      const listed = listedSchema.parse(
        JSON.parse(text(await tool("bb_mcp_list_skills", {}))),
      );
      expect(
        listed.skills.map((skill) => [skill.skill, skill.approved]),
      ).toEqual([
        [REFUNDS, false],
        [WORKFLOW, false],
      ]);

      const loading = tool("bb_mcp_load_skill", {
        skill: WORKFLOW,
        reason: "To follow the team's conventions.",
      });
      const asked = await card();
      expect(asked.entry.threadId).toBe(THREAD.threadId);
      expect(asked.payload.title).toBe(
        'Load the skill "git-workflow" from Docs?',
      );
      expect(asked.payload.rows.map((row) => [row.label, row.value])).toEqual([
        ["Skill", "git-workflow"],
        ["What it does", "Follow the Git conventions of docs."],
        ["From", "Docs (docs)"],
        ["Address", WORKFLOW],
        ["Files", "2 files, 151 bytes"],
        [
          "Approval",
          "Until a file of the skill changes. Revoke it on the connection's page in Settings.",
        ],
      ]);
      expect(asked.payload.warnings).toEqual([
        "Its instructions come from Docs, not from bb or you. The agent is told where they come from.",
      ]);
      expect(asked.payload.reason).toBe("To follow the team's conventions.");
      answer(asked, "approve");
      const loaded = text(await loading);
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
        text(await tool("bb_mcp_load_skill", { skill: WORKFLOW })),
      ).toContain("# Git workflow");
      expect(
        await tool(
          "bb_mcp_read_skill_file",
          { skill: WORKFLOW, file: "references/GUIDE.md" },
          "thr_other",
        ),
      ).toMatchObject({ isError: true });
    },
  );

  it("asks again when the skill changed and refuses a changed file under the old approval", async () => {
    const { tool, card, answer, fake } = await load();
    const first = tool("bb_mcp_load_skill", { skill: WORKFLOW });
    answer(await card(), "approve");
    await first;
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
    ).toContain("changed since the skill was approved");
    const again = tool("bb_mcp_load_skill", { skill: WORKFLOW });
    const asked = await card();
    answer(asked, "approve");
    expect(text(await again)).toContain("# Git workflow");
    expect(
      text(
        await tool("bb_mcp_read_skill_file", {
          skill: WORKFLOW,
          file: "references/GUIDE.md",
        }),
      ),
    ).toBe("Branch from develop.\n");
  });

  it("loads nothing when the person declines, says so as a result and not as an error, and says its allowed-tools are not granted", async () => {
    const { tool, card, answer } = await load();
    const declined = tool("bb_mcp_load_skill", { skill: REFUNDS });
    const asked = await card();
    expect(asked.payload.warnings).toContain(
      "It asks for these tools: Bash. bb does not grant them.",
    );
    answer(asked, "decline");
    expect(await declined).not.toMatchObject({ isError: true });
    expect(text(await declined)).toBe(
      'The person declined to load the skill "refunds" from Docs. Do not ask again unless they say so.',
    );
    expect(
      await tool("bb_mcp_load_skill", {
        skill: "skill://git-workflow/SKILL.md",
      }),
    ).toMatchObject({ isError: true });
  });

  it("shows approvals on the connection, revokes them, and forgets them with the connection", async () => {
    const { host, tool, card, answer } = await load();
    const rpc = host.harness.behavior.callRpc;
    const loading = tool("bb_mcp_load_skill", { skill: WORKFLOW });
    answer(await card(), "approve");
    await loading;
    expect(await rpc("skills.list", { connection: "docs" })).toMatchObject({
      skills: [
        { uri: "skill://billing/refunds/SKILL.md", state: "not_approved" },
        { uri: "skill://git-workflow/SKILL.md", state: "approved", files: 2 },
      ],
      error: null,
    });
    const listed = await host.harness.behavior.runCli(["skills", "docs"]);
    expect(listed.stdout).toContain(`${WORKFLOW}  approved`);
    expect(
      await rpc("skills.revoke", {
        connection: "docs",
        uri: "skill://git-workflow/SKILL.md",
      }),
    ).toEqual({ revoked: true });
    const again = tool("bb_mcp_load_skill", { skill: WORKFLOW });
    answer(await card(), "approve");
    await again;
    expect(
      (await host.harness.behavior.runCli(["revoke-skill", "docs", WORKFLOW]))
        .exitCode,
    ).toBe(0);
    await host.harness.behavior.runCli(["remove", "docs"]);
    await expect(rpc("skills.list", { connection: "docs" })).rejects.toThrow();
  });

  it("names a connection's skills in the thread instructions once bb has seen them", async () => {
    const { host } = await load();
    const instructions = (): string =>
      host.harness.registrations.instructionProvider?.(THREAD) ?? "";
    expect(instructions()).not.toContain("skills");
    await expect
      .poll(instructions)
      .toContain(
        "Their skills (load one with bb_mcp_load_skill before its kind of task): docs/refunds, docs/git-workflow.",
      );
  });

  it("lets the person attach a skill with $ and treats picking it as their consent", async () => {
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
    expect(
      await host.harness.behavior.callRpc("skills.list", {
        connection: "docs",
      }),
    ).toMatchObject({
      skills: expect.arrayContaining([
        expect.objectContaining({ name: "git-workflow", state: "approved" }),
      ]),
    });
  });
});
