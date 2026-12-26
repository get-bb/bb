import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import { SkillRegistry as Contract } from "@get-bb/plugin/experimental";
import { createRegistry } from "bb-plugin-bb--skills-marketplace/registry";
import {
  createSkillRegistry,
  type SkillRegistry,
} from "../../src/services/skills/skill-registry.js";

export function createTestSkillRegistry(): SkillRegistry {
  const registry = createSkillRegistry();
  const { signal } = new AbortController();
  const { provider } = createProvider(
    Contract as unknown as GraphService,
    createRegistry({ log: { warn: () => {} }, signal }),
    {
      plugin: "bb--skills-marketplace",
      signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  registry.connect(provider);
  return registry;
}
