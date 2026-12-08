import fs from "node:fs/promises";
import path from "node:path";
import { MAX_SKILL_TREE_FILES } from "@bb/host-daemon-contract/skill-tree";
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
  const assets = path.join(skillsRoot, name, "assets");
  await fs.mkdir(assets, { recursive: true });
  await fs.writeFile(
    path.join(skillsRoot, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: Use ${name} in the integration test.\n---\n`,
  );
  for (let start = 0; start < assetCount; start += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, assetCount - start) }, (_, offset) =>
        fs.writeFile(
          path.join(assets, `asset-${start + offset}.svg`),
          "<svg/>\n",
        ),
      ),
    );
  }
}

it.each(["thread.start", "turn.submit"] as const)(
  "keeps a 1,500-file user skill and leaves out skills the host daemon refuses instead of failing %s",
  (command) =>
    withHarness(async (harness) => {
      const project = await createProjectFixture(harness, "Oversized skill");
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
      await writeUserSkill(skillsRoot, "asset-heavy-skill", 1_500);
      await writeUserSkill(skillsRoot, "oversized-skill", MAX_SKILL_TREE_FILES);
      if (process.platform !== "win32") {
        await writeUserSkill(skillsRoot, "backslash-skill", 1);
        await fs.writeFile(
          path.join(skillsRoot, "backslash-skill", "assets", "a\\b.svg"),
          "<svg/>\n",
        );
        await writeUserSkill(skillsRoot, "drive-root-skill", 1);
        await fs.writeFile(path.join(skillsRoot, "drive-root-skill", "c:"), "");
      }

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
        .toEqual(["asset-heavy-skill", "ordinary-skill"]);

      if (existing === null) {
        await createReadyThread(harness, threadOptions);
        return;
      }
      await sendTextMessage(harness.api, existing.thread.id, {
        text: "follow-up",
      });
      await waitForThreadStatus(harness.api, existing.thread.id, "idle");
      expect(await getThreadOutput(harness.api, existing.thread.id)).toContain(
        "follow-up",
      );
    }),
);
