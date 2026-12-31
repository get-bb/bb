import type { LoggedWorkSessionDeps } from "../../types.js";
import { getPluginSkillRootContributions } from "../plugins/plugin-agent-contributions.js";
import { generatedSkillsRootPath } from "../plugins/plugin-commands-skill.js";
import type { SkillAudience } from "./agent-skills.js";
import {
  listSkillCandidates,
  type ProjectInjectedSkillSource,
  type ResolvedSkillCatalogEntry,
  type SharedInjectedSkillSource,
} from "./injected-skills.js";

interface ResolveSkillCatalogSourcesArgs extends Partial<SkillAudience> {
  pluginSkillSelections?: ReadonlyMap<string, ReadonlySet<string>>;
  projectSkillSources?: readonly ProjectInjectedSkillSource[];
  sharedSkillSources?: readonly SharedInjectedSkillSource[];
}

export async function resolveSkillCatalog(
  deps: Pick<
    LoggedWorkSessionDeps,
    "agentSkills" | "config" | "logger" | "skillTreeRegistry"
  >,
  args: ResolveSkillCatalogSourcesArgs = {},
): Promise<ResolvedSkillCatalogEntry[]> {
  const candidates = await listSkillCandidates(deps.logger, {
    additionalSkillsRootPaths: [
      ...deps.config.inheritedSkillsRootPaths,
      generatedSkillsRootPath(deps.config.dataDir),
    ],
    dataDir: deps.config.dataDir,
    pluginSkillRoots: getPluginSkillRootContributions(),
    ...(args.pluginSkillSelections !== undefined
      ? { pluginSkillSelections: args.pluginSkillSelections }
      : {}),
    ...(args.projectSkillSources !== undefined
      ? { projectSkillSources: args.projectSkillSources }
      : {}),
    ...(args.sharedSkillSources !== undefined
      ? { sharedSkillSources: args.sharedSkillSources }
      : {}),
    skillTreeRegistry: deps.skillTreeRegistry,
  });
  return deps.agentSkills.choose(candidates, {
    threadId: args.threadId ?? null,
    projectId: args.projectId ?? null,
    providerId: args.providerId ?? null,
  });
}
