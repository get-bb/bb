import { AgentSkills, SkillRegistry } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { agentSkills } from "./agent-skills.js";
import { SkillsScreen } from "./contract.js";

export default definePlugin({
  optional: [SkillRegistry],
  provides: [AgentSkills, SkillsScreen],
  apply(ctx) {
    ctx.provide(AgentSkills, agentSkills);
    let marketplace = false;
    const screen = ctx.provide(SkillsScreen, {
      marketplace: () => marketplace,
    });
    const show = (on: boolean) => {
      marketplace = on;
      screen.refresh("marketplace");
    };
    ctx.inject([SkillRegistry], () => {
      show(true);
      return () => show(false);
    });
  },
});
