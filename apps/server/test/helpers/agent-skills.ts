import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import { AgentSkills as Contract } from "@get-bb/plugin/experimental";
import { agentSkills } from "bb-plugin-bb--skills/agent-skills";
import {
  createAgentSkills,
  type AgentSkills,
} from "../../src/services/skills/agent-skills.js";
import {
  listSkillCandidates,
  type ResolveInjectedSkillSourcesArgs,
} from "../../src/services/skills/injected-skills.js";
import type { ServerLogger } from "../../src/types.js";

export function createTestAgentSkills(
  logger: ServerLogger,
  implementation: object = agentSkills,
): AgentSkills {
  const skills = createAgentSkills(logger);
  const { signal } = new AbortController();
  const { provider } = createProvider(
    Contract as unknown as GraphService,
    implementation,
    {
      plugin: "bb--skills",
      signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  skills.connect(provider);
  return skills;
}

export async function resolveSkillCatalogEntries(
  logger: ServerLogger,
  args: ResolveInjectedSkillSourcesArgs,
) {
  return createTestAgentSkills(logger).choose(
    await listSkillCandidates(logger, args),
    { threadId: null, projectId: null, providerId: null },
  );
}
