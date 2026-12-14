import { definePlugin } from "archived-sdk/next";
export const entry = definePlugin({
  inject: [
    "agents",
    "providers",
    "threads",
    "projects",
    "environments",
    "terminals",
    "hosts",
  ],
  apply(ctx) {
    ctx.agents.configure(() => ({ skills: ["legacy"] }));
    ctx.agents.instructions(({ projectId }) => projectId);
    ctx.agents.mcpServers(() => [
      { name: "demo", url: "https://example.org/mcp" },
    ]);
    const provider = ctx.providers.byId("demo");
    provider.contributeEnv(({ hostId }) => [
      { name: "HOST", value: hostId, reason: "test" },
    ]);
    provider.contributeEnvHealth(() => ({
      label: "ok",
      statusMessage: "ready",
    }));
    const thread = ctx.threads.byId("t");
    const { send } = thread;
    read = async () => [
      await send("hello"),
      await thread.metadata.get(),
      await ctx.projects.byId("p").get(),
      await ctx.environments.byId("e").repos(),
      await ctx.hosts.byId("h").get(),
      await ctx.terminals.byId("s").get(),
      await provider.models(),
    ];
  },
});
export let read;
