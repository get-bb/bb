import { definePlugin } from "@get-bb/plugin-sdk/next";
import { introduction } from "./introduction.js";

export default definePlugin({
  inject: ["agent/configure", "agent/instructions", "settings"],
  async apply(ctx) {
    const settings = ctx.settings.define({
      introduction: {
        type: "boolean",
        label: "Send BB introduction",
        description:
          "Tell agents about the BB CLI, threads, and clickable links. Applies to new agent sessions.",
        default: true,
      },
      skills: {
        type: "boolean",
        label: "Enable bundled skills",
        description: "Make the selected BB guide skills available to agents.",
        default: true,
      },
      bbCli: {
        type: "boolean",
        label: "BB CLI skill",
        description: "Inspect and manage BB through the CLI.",
        default: true,
      },
      pluginAuthoring: {
        type: "boolean",
        label: "Plugin authoring skill",
        description: "Create and change BB plugins and SDK extensions.",
        default: true,
      },
      skillCreator: {
        type: "boolean",
        label: "Skill creator skill",
        description: "Create and improve BB skills.",
        default: true,
      },
      submitPlugin: {
        type: "boolean",
        label: "Plugin publishing skill",
        description: "List a BB plugin on the public marketplace.",
        default: true,
      },
    });
    let current = await settings.get();
    settings.onChange((next) => {
      current = next;
    });
    ctx.on("agent/instructions", () =>
      current.introduction ? introduction : null,
    );
    ctx.on("agent/configure", () => ({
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
