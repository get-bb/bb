import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const SKILLS = "io.modelcontextprotocol/skills";
const Listed = z.object({
  skills: z.array(z.object({ uri: z.string() }).loose()),
});
const Contents = z.object({
  contents: z.array(z.object({ uri: z.string(), text: z.string() })),
});

it("a native agent that declares skills lists, gets and reads two connections' skills through bb's one endpoint", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const notes = await rig.addFakeServer("Notes", { skills: true });
  await rig.addFakeServer("Docs", { skills: true });
  const agent = await rig.startNativeAgent({
    capabilities: { extensions: { [SKILLS]: {} } },
  });

  expect((await agent.server()).capabilities?.extensions).toMatchObject({
    [SKILLS]: {},
  });
  const listed = Listed.parse(await agent.result("skills/list", {}));
  expect(listed.skills.map((skill) => skill.uri).sort()).toEqual([
    "skill://docs/billing/refunds/SKILL.md",
    "skill://docs/git-workflow/SKILL.md",
    "skill://notes/billing/refunds/SKILL.md",
    "skill://notes/git-workflow/SKILL.md",
  ]);

  const got = await agent.result("skills/get", {
    uri: "skill://notes/git-workflow/SKILL.md",
  });
  expect(JSON.stringify(got)).toContain(
    '"uri":"skill://notes/git-workflow/SKILL.md"',
  );

  const main = Contents.parse(
    await agent.result("resources/read", {
      uri: "skill://notes/git-workflow/SKILL.md",
    }),
  );
  expect(main.contents[0]?.text).toContain("Read references/GUIDE.md first.");
  const guide = Contents.parse(
    await agent.result("resources/read", {
      uri: "skill://docs/git-workflow/references/GUIDE.md",
    }),
  );
  expect(guide.contents[0]?.text).toBe("Branch from main on docs.\n");
  expect(
    await agent.request("skills/get", { uri: "skill://nowhere/x/SKILL.md" }),
  ).toMatchObject({ error: expect.any(Object) });

  await notes.upstream.setSkillFile(
    "release/SKILL.md",
    "---\nname: release\ndescription: Cut a release.\n---\n\nTag it.\n",
  );
  await expect
    .poll(
      async () => {
        const again = Listed.parse(await agent.result("skills/list", {}));
        return again.skills.map((skill) => skill.uri);
      },
      { timeout: 10000 },
    )
    .toContain("skill://notes/release/SKILL.md");
}, 120000);
