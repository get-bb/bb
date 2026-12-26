import { SkillRegistry } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { SkillsScreen } from "./contract.js";

export default definePlugin({
  optional: [SkillRegistry],
  provides: [SkillsScreen],
  apply(ctx) {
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
