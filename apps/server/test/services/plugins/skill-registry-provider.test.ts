import { registrySkillsPageSchema } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSkillRegistry } from "../../../src/services/skills/skill-registry.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

const PLUGIN = "bb--skills-marketplace";

describe("the skill registry from the bundled plugin", () => {
  let harness: TestAppHarness;
  const search = () => harness.app.request("/api/v1/skills-registry?q=find");

  beforeEach(async () => {
    harness = await createTestAppHarness();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  id: "github.com/vercel-labs/skills/find-skills",
                  slug: "find-skills",
                  name: "find-skills",
                  source: "github.com/vercel-labs/skills",
                  installs: 7,
                  installUrl: null,
                  url: "https://www.skills.sh/vercel-labs/skills/find-skills",
                },
              ],
            }),
          ),
      ),
    );
    vi.stubEnv("VERCEL_OIDC_TOKEN", "token");
    expect(
      await harness.pluginService.install("builtin:skills-marketplace", {
        kind: "root",
      }),
    ).toMatchObject({ id: PLUGIN, status: "running" });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await harness.cleanup();
  });

  it("answers while the plugin is on and says so when it is off", async () => {
    const found = registrySkillsPageSchema.parse(await (await search()).json());
    expect(found.skills.map(({ skillId }) => skillId)).toEqual(["find-skills"]);

    await harness.pluginService.setEnabled(PLUGIN, false);
    const off = {
      code: "not_configured",
      message:
        "The skill registry is off. Turn on the Skills marketplace plugin to find and install skills.",
    };
    const post = (path: string, body: object) =>
      harness.app.request("/api/v1/skills-registry" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const response of [
      await search(),
      await post("/entries", { ids: ["owner/repo/find-skills"] }),
      await post("/install", { registrySkillId: "owner/repo/find-skills" }),
    ]) {
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject(off);
    }

    await harness.pluginService.setEnabled(PLUGIN, true);
    expect((await search()).status).toBe(200);
  });

  it("holds requests until plugins have started", async () => {
    const registry = createSkillRegistry();
    const answered = vi.fn();
    const request = registry.use(async () => "found").finally(answered);
    await Promise.resolve();
    expect(answered).not.toHaveBeenCalled();
    registry.pluginsStarted();
    await expect(request).rejects.toMatchObject({ status: 501 });
  });
});
