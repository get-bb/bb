import type { Client } from "@get-bb/plugin";
import type { SkillRegistry } from "@get-bb/plugin/experimental";
import { HttpError } from "@get-bb/plugin/server";
import { downloadSkill } from "./skills-sh-download.js";
import {
  hasLoadableSkillContent,
  invalidRequest,
  isRegistrySource,
  isSkillName,
  packageRefForSource,
  parseRegistrySkillId,
  githubRepoForSource,
  httpError,
} from "./skills-sh-parse.js";
import {
  fetchRegistryRepositoryStars,
  fetchRegistrySkillDetail,
  listRegistrySkills,
  resolveRegistrySkillById,
} from "./skills-sh.js";

export function createRegistry({
  log,
  signal,
}: {
  log: { warn(message: string): void };
  signal: AbortSignal;
}): Client<typeof SkillRegistry> {
  async function fromSkillsSh<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof HttpError && error.status < 500) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      log.warn(`skills.sh registry fetch failed: ${reason}`);
      throw httpError(
        503,
        "skills_registry_unavailable",
        "skills.sh is unavailable",
      );
    }
  }

  return {
    search: ({ query, page, perPage }) =>
      fromSkillsSh(() => listRegistrySkills(query, page, perPage)),
    get: ({ registrySkillId }) =>
      fromSkillsSh(() => resolveRegistrySkillById(registrySkillId)),
    async detail({ source, skillId }) {
      if (!isRegistrySource(source) || !isSkillName(skillId))
        throw invalidRequest("Expected a valid source and skillId");
      const detail = await fromSkillsSh(() =>
        fetchRegistrySkillDetail(source, skillId),
      );
      if (!hasLoadableSkillContent(detail))
        throw httpError(
          404,
          "registry_skill_unavailable",
          "Registry skill source is unavailable",
        );
      return detail;
    },
    async repositoryStars({ source }) {
      if (!isRegistrySource(source) || githubRepoForSource(source) === null)
        throw invalidRequest("Expected a valid GitHub repository source");
      const stars = await fetchRegistryRepositoryStars(source);
      if (stars === null)
        throw httpError(
          503,
          "registry_repository_stars_unavailable",
          "GitHub repository stars are unavailable",
        );
      return { stars };
    },
    async download({ registrySkillId, directory }) {
      const { source, skillId } = parseRegistrySkillId(registrySkillId);
      return {
        directory: await downloadSkill({
          cwd: directory,
          packageRef: packageRefForSource(source),
          skillId,
          signal,
        }),
      };
    },
  };
}
