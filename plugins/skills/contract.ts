import { defineService, local, slot, state } from "@get-bb/plugin";
import { z } from "zod";

export const SkillsScreen = defineService("bb--skills", {
  marketplace: state({
    access: "everyone",
    description: "Whether a plugin that finds new skills is on.",
    output: z.boolean(),
  }),
});

export const SkillsView = defineService(
  "bb--skills/view",
  {
    browse: slot<{ registrySkillId: string | null }>(),
    openRegistrySkill: local<(registrySkillId: string) => void>(),
    openSkill: local<(skillId: string) => void>(),
  },
  { on: "app" },
);
