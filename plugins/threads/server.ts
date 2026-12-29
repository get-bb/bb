import { AiServices } from "@get-bb/plugin";
import { ThreadTitles } from "@get-bb/plugin/bb-only";
import { definePlugin } from "@get-bb/plugin/server";
import { createTitles } from "./titles.js";

export default definePlugin({
  inject: [AiServices],
  provides: [ThreadTitles],
  apply(ctx) {
    ctx.provide(ThreadTitles, createTitles(ctx.aiServices));
  },
});
