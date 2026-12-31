import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createAgentSkills } from "../../src/services/skills/agent-skills.js";
import { resolveSkillCatalog } from "../../src/services/skills/skill-catalog.js";
import type { ResolvedSkillCatalogEntry } from "../../src/services/skills/injected-skills.js";
import type { ServerLogger } from "../../src/types.js";
import { createTestAgentSkills } from "../helpers/agent-skills.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const logger: ServerLogger = {
  debug: () => undefined,
  error: vi.fn(),
  info: () => undefined,
  warn: () => undefined,
};
const audience = { threadId: null, projectId: "proj_1", providerId: "codex" };

function found(name: string, pluginId?: string): ResolvedSkillCatalogEntry {
  return {
    provenance: pluginId ? { kind: "plugin", pluginId } : { kind: "user" },
    runtimeSource: {
      kind: "tree",
      sourceType: "data-dir",
      name,
      description: name,
      treeHash: pluginId ?? "user",
      entryPath: "SKILL.md",
    },
  };
}

describe("choosing an agent's skills", () => {
  it("asks the provider and keeps one known skill of each name, sorted", async () => {
    const choose = vi.fn(async () => ["2", "0", "1", "7", "nope"]);
    const skills = createTestAgentSkills(logger, { choose });
    const candidates = [found("write"), found("draw", "a"), found("draw", "b")];
    expect(await skills.choose(candidates, audience)).toEqual([
      candidates[2],
      candidates[0],
    ]);
    expect(choose).toHaveBeenCalledWith({
      ...audience,
      candidates: [
        {
          id: "0",
          name: "write",
          description: "write",
          scope: "bb-user",
          pluginId: null,
        },
        {
          id: "1",
          name: "draw",
          description: "draw",
          scope: "plugin",
          pluginId: "a",
        },
        {
          id: "2",
          name: "draw",
          description: "draw",
          scope: "plugin",
          pluginId: "b",
        },
      ],
    });
  });

  it("gives none, and says why in the log, when the provider fails", async () => {
    const skills = createTestAgentSkills(logger, {
      choose: async () => {
        throw new Error("broken");
      },
    });
    expect(await skills.choose([found("draw")], audience)).toEqual([]);
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it("waits for the plugins to start", async () => {
    const skills = createAgentSkills(logger);
    const chosen = vi.fn();
    const answer = skills.choose([found("draw")], audience).then(chosen);
    await Promise.resolve();
    expect(chosen).not.toHaveBeenCalled();
    skills.pluginsStarted();
    await answer;
    expect(chosen).toHaveBeenCalledWith([]);
  });
});

describe("the Skills plugin", () => {
  let harness: TestAppHarness;
  const names = async () =>
    (await resolveSkillCatalog(harness.deps)).map(
      ({ runtimeSource }) => runtimeSource.name,
    );

  beforeEach(async () => {
    harness = await createTestAppHarness();
    const skill = path.join(harness.config.dataDir, "skills", "draw");
    await mkdir(skill, { recursive: true });
    await writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: draw\ndescription: Draw things\n---\n",
    );
    expect(
      await harness.pluginService.install("builtin:skills", { kind: "root" }),
    ).toMatchObject({ id: "bb--skills", status: "running" });
  });
  afterEach(() => harness.cleanup());

  it("gives agents their skills only while it is on", async () => {
    expect(await names()).toContain("draw");
    await harness.pluginService.setEnabled("bb--skills", false);
    expect(await names()).toEqual([]);
    await harness.pluginService.setEnabled("bb--skills", true);
    expect(await names()).toContain("draw");
  });

  it("never leaves an agent without skills while it reloads", async () => {
    let reloading = true;
    const reload = harness.pluginService
      .reload("bb--skills")
      .finally(() => (reloading = false));
    let asked = 0;
    while (reloading) {
      expect(await names()).toContain("draw");
      asked += 1;
    }
    await reload;
    expect(asked).toBeGreaterThan(1);
    expect(await names()).toContain("draw");
  });
});
