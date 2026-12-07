import fs from "node:fs/promises";
import path from "node:path";
import { skillListResponseSchema } from "@bb/server-contract";
import { expect, it } from "vitest";
import { getThreadOutput, sendTextMessage } from "../../helpers/api.js";
import { waitForThreadStatus } from "../../helpers/assertions.js";
import { withHarness } from "../../helpers/harness.js";
import { createProjectFixture, createReadyThread } from "./shared.js";

async function writeUserSkill(
  skillsRoot: string,
  name: string,
  assetCount: number,
): Promise<void> {
  const root = path.join(skillsRoot, name);
  const assets = path.join(root, "assets");
  await fs.mkdir(assets, { recursive: true });
  await fs.writeFile(
    path.join(root, "SKILL.md"),
    `---\nname: ${name}\ndescription: A skill for the integration test.\n---\n\n# Test skill\n`,
  );
  for (let index = 0; index < assetCount; index++) {
    await fs.writeFile(path.join(assets, `asset-${index}.txt`), "asset\n");
  }
}

it.each(["thread.start", "turn.submit"] as const)(
  "isolates an over-limit global skill from %s",
  (command) =>
    withHarness(async (harness) => {
      const project = await createProjectFixture(harness, "User Skill Smoke");
      const threadOptions = {
        projectId: project.id,
        workspace: { type: "unmanaged" as const, path: harness.repoDir },
      };
      const existing =
        command === "turn.submit"
          ? await createReadyThread(harness, threadOptions)
          : null;

      const skillsRoot = path.join(harness.server.config.dataDir, "skills");
      await writeUserSkill(skillsRoot, "ordinary-skill", 1);
      await writeUserSkill(skillsRoot, "oversized-skill", 1_000);

      const response = await harness.api.projects[":id"].skills.$get({
        param: { id: project.id },
        query: { environmentId: "" },
      });
      expect(response.status).toBe(200);
      const { skills } = skillListResponseSchema.parse(await response.json());
      expect
        .soft(
          skills
            .filter(({ scope }) => scope === "bb-user")
            .map(({ name }) => name),
        )
        .toEqual(["ordinary-skill"]);

      if (existing === null) {
        await createReadyThread(harness, threadOptions);
        return;
      }

      await sendTextMessage(harness.api, existing.thread.id, {
        text: "follow-up delay:1000",
      });
      await waitForThreadStatus(harness.api, existing.thread.id, "active");
      await waitForThreadStatus(harness.api, existing.thread.id, "idle");
      expect(await getThreadOutput(harness.api, existing.thread.id)).toContain(
        "follow-up",
      );
    }),
);
