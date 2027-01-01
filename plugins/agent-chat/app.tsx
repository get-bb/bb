import { definePlugin } from "@get-bb/plugin/app";
import { AgentChat } from "./contract";
import { parts } from "./src/parts";

export default definePlugin({
  provides: [AgentChat],
  apply(ctx) {
    ctx.provide(AgentChat, parts);
  },
});
