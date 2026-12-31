import { SkillRegistry } from "@get-bb/plugin/bb-only";
import { definePlugin } from "@get-bb/plugin/server";
import { createRegistry } from "./registry.js";

export default definePlugin({
  provides: [SkillRegistry],
  apply(ctx) {
    ctx.provide(
      SkillRegistry,
      createRegistry({ log: ctx.log, signal: ctx.signal }),
    );
  },
});
