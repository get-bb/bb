import { definePlugin, defineService, remote } from "archived-sdk/next";
import { schema } from "./wire.mjs";
const directory = defineService("archive:directory", {
  label: remote({ ...schema, method: "lookup" }),
});
export const server = definePlugin({
  inject: ["hosts", "agent/instructions"],
  provides: { directory },
  apply(ctx) {
    ctx.on("agent/instructions", ({ projectId }) => "project:" + projectId);
    ctx.provide("directory", {
      async label(id) {
        return (await ctx.hosts.get(id)).name;
      },
    });
  },
});
export let client;
export default definePlugin({
  runtime: "app",
  inject: [directory],
  apply(ctx) {
    client = ctx.directory;
  },
});
export function worker(stop) {
  return definePlugin({
    runtime: "host",
    contract: { echo: schema },
    apply(ctx) {
      ctx.effect(() => stop);
      return { echo: async (input) => input };
    },
  });
}
