import { Agents } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { introduction } from "./introduction.js";

export default definePlugin({
  inject: [Agents],
  settings: {
    introduction: {
      type: "boolean",
      label: "Send BB introduction",
      description:
        "Tell agents about the BB CLI, threads, and clickable links. Applies to new agent sessions.",
      default: true,
      live: true,
    },
    skills: {
      type: "boolean",
      label: "Enable bundled skills",
      description: "Make the selected BB guide skills available to agents.",
      default: true,
      live: true,
    },
    bbCli: {
      type: "boolean",
      label: "BB CLI skill",
      description: "Inspect and manage BB through the CLI.",
      default: true,
      live: true,
    },
    pluginAuthoring: {
      type: "boolean",
      label: "Plugin authoring skill",
      description: "Create and change BB plugins and SDK extensions.",
      default: true,
      live: true,
    },
    skillCreator: {
      type: "boolean",
      label: "Skill creator skill",
      description: "Create and improve BB skills.",
      default: true,
      live: true,
    },
    submitPlugin: {
      type: "boolean",
      label: "Plugin publishing skill",
      description: "List a BB plugin on the public marketplace.",
      default: true,
      live: true,
    },
  },
  apply(ctx) {
    const current = ctx.settings;
    ctx.on("agents/instructions", () =>
      current.introduction ? introduction : null,
    );
    ctx.on("agents/configure", () => ({
      skills: current.skills
        ? [
            ...(current.bbCli ? ["bb-cli"] : []),
            ...(current.pluginAuthoring ? ["bb-plugin-authoring"] : []),
            ...(current.skillCreator ? ["skill-creator"] : []),
            ...(current.submitPlugin ? ["publish-a-plugin"] : []),
          ]
        : [],
    }));
  },
});
