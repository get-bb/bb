import { Agents, Cli, Storage } from "@get-bb/plugin";
import {
  CliError,
  cliCommand,
  defineCli,
  definePlugin,
} from "@get-bb/plugin/server";
import { z } from "zod";

export const MAX_CUSTOM_INSTRUCTIONS_LENGTH = 4096;
const STORAGE_KEY = "customInstructions";
const customInstructionsSchema = z
  .string()
  .max(
    MAX_CUSTOM_INSTRUCTIONS_LENGTH,
    `Custom instructions must be at most ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} characters`,
  );

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

export default definePlugin({
  inject: [Agents, Cli, Storage],
  settings: {
    instructions: {
      type: "string",
      label: "Custom instructions",
      description:
        "Give agents extra instructions and context for tasks on this bb host.",
      multiline: true,
      schema: customInstructionsSchema,
      default: "",
      live: true,
    },
  },
  async apply(ctx) {
    const legacy = await ctx.storage.kv.get<string>(STORAGE_KEY);
    if (legacy !== undefined) {
      if (ctx.settings.instructions.length === 0 && legacy.length > 0) {
        await ctx.saveSettings({ instructions: legacy });
      }
      await ctx.storage.kv.delete(STORAGE_KEY);
    }

    ctx.on("agents/instructions", () =>
      ctx.settings.instructions.trim().length > 0
        ? ctx.settings.instructions
        : null,
    );

    ctx.cli.register(
      defineCli({
        name: "instructions",
        summary: "Read and update the custom instructions injected into agents",
        description:
          "The text is appended to the instructions bb already gives every agent on this host.",
        commands: {
          get: cliCommand({
            summary: "Print the current custom instructions",
            options: { json: JSON_OPTION },
            run: (input) => ({
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ instructions: ctx.settings.instructions })
                : ctx.settings.instructions,
            }),
          }),
          set: cliCommand({
            summary: "Replace the custom instructions",
            positionals: [
              {
                name: "text",
                description: `Replacement instructions, joined with single spaces; at most ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} characters`,
                required: true,
                variadic: true,
              },
            ],
            options: { json: JSON_OPTION },
            async run(input) {
              const parsed = customInstructionsSchema.safeParse(
                input.positionals.text.join(" "),
              );
              if (!parsed.success) {
                throw new CliError(
                  parsed.error.issues[0]?.message ?? "invalid instructions",
                  { code: "invalid_instructions" },
                );
              }
              await ctx.saveSettings({ instructions: parsed.data });
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ instructions: ctx.settings.instructions })
                  : "Custom instructions updated",
              };
            },
          }),
          clear: cliCommand({
            summary: "Clear the custom instructions",
            options: { json: JSON_OPTION },
            async run(input) {
              await ctx.saveSettings({ instructions: "" });
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ instructions: "" })
                  : "Custom instructions cleared",
              };
            },
          }),
        },
      }),
    );
  },
});
