import type { Client } from "@get-bb/plugin";
import type { AgentSkills } from "@get-bb/plugin/experimental";

export const agentSkills: Client<typeof AgentSkills> = {
  async choose({ candidates }) {
    const names = new Set<string>();
    return candidates.flatMap(({ id, name }) => {
      if (names.has(name)) return [];
      names.add(name);
      return [id];
    });
  },
};
