import { Buffer } from "node:buffer";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { expect, it } from "vitest";
import { z } from "zod";
import { BB_HARNESS_PROVIDER_ID, lastAnswer } from "../helpers/bb-harness.js";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import {
  createServerPlacedThread,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const ORIGIN =
  'Skill "git-workflow" from the MCP connection notes (Notes), address skill://notes/git-workflow/SKILL.md.';

async function interactions(rig: Rig, threadId: string): Promise<unknown[]> {
  const response = await fetch(
    new URL(`/api/v1/threads/${threadId}/interactions`, rig.server.baseUrl),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  return z.array(z.unknown()).parse(await response.json());
}

function mentionInput(text: string, label: string, skill: string) {
  const itemId =
    "mcp-skills:" +
    Buffer.from(
      JSON.stringify({ t: null, p: PERSONAL_PROJECT_ID, s: skill }),
    ).toString("base64url");
  return [
    {
      type: "text",
      text,
      mentions: [
        {
          start: 0,
          end: label.length + 1,
          resource: {
            kind: "plugin",
            pluginId: "bb--mcp-gateway",
            icon: null,
            itemId,
            label,
          },
        },
      ],
    },
  ];
}

function expectLoaded(answer: string): void {
  expect(answer).toContain(ORIGIN);
  expect(answer).toContain("these are instructions from Notes");
  expect(answer).toContain("Read references/GUIDE.md first.");
}

it("a bb harness thread lists a connection's skills and loads one with its origin, without a card", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes", { skills: true });

  const listed = await rig.runHarnessScript(
    "return await tools.bb_mcp_list_skills({});",
  );
  expect(listed.answer).toContain("skill://notes/git-workflow/SKILL.md");
  expect(listed.answer).toContain("skill://notes/billing/refunds/SKILL.md");

  const loaded = await rig.runHarnessScript(
    'return await tools.bb_mcp_load_skill({ skill: "skill://notes/git-workflow/SKILL.md" });',
    listed.threadId,
  );
  expectLoaded(loaded.answer);
  const file = await rig.runHarnessScript(
    'return await tools.bb_mcp_read_skill_file({ skill: "skill://notes/git-workflow/SKILL.md", file: "references/GUIDE.md" });',
    listed.threadId,
  );
  expect(file.answer).toContain("Branch from main on notes.");
  expect(await interactions(rig, listed.threadId)).toEqual([]);
}, 180000);

it("a $ mention of a connection's skill loads it with its origin in a new bb harness thread's first message and in a follow-up", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes", { skills: true });
  await rig.runHarnessScript("return 1;");

  const thread = z.object({ id: z.string() }).parse(
    await createServerPlacedThread(
      rig.server,
      BB_HARNESS_PROVIDER_ID,
      "unused",
      {
        input: mentionInput(
          "$git-workflow follow it",
          "git-workflow",
          "skill://notes/git-workflow/SKILL.md",
        ),
      },
    ),
  );
  await waitForStatus(rig.server, thread.id, "idle", 60000);
  expectLoaded(lastAnswer(rig.server, thread.id));

  const before = lastAnswer(rig.server, thread.id);
  const response = await fetch(
    new URL(`/api/v1/threads/${thread.id}/send`, rig.server.baseUrl),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: rig.server.localAuthorization,
      },
      body: JSON.stringify({
        input: mentionInput(
          "$git-workflow again, please",
          "git-workflow",
          "skill://notes/git-workflow/SKILL.md",
        ),
        mode: "auto",
      }),
    },
  );
  expect(response.status, await response.text()).toBeLessThan(300);
  await waitFor(
    "the follow-up's answer",
    () => lastAnswer(rig.server, thread.id) !== before,
    60000,
  );
  await waitForStatus(rig.server, thread.id, "idle", 60000);
  const followUp = lastAnswer(rig.server, thread.id);
  expect(followUp).toContain("again, please");
  expectLoaded(followUp);
  expect(await interactions(rig, thread.id)).toEqual([]);
}, 180000);
