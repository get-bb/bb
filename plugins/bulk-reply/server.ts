import { Cli, Threads } from "@get-bb/plugin";
import {
  CliError,
  cliCommand,
  defineCli,
  definePlugin,
} from "@get-bb/plugin/server";

const MODES = ["queue-if-active", "steer-if-active"] as const;

function isMode(value: string): value is (typeof MODES)[number] {
  return (MODES as readonly string[]).includes(value);
}

export default definePlugin({
  inject: [Cli, Threads],
  apply(ctx) {
    ctx.cli.register(
      defineCli({
        name: "bulk-reply",
        access: "everyone",
        summary: "Send one message to several threads",
        commands: {
          send: cliCommand({
            summary: "Send a follow-up to every --thread, in order",
            description:
              "Stops at the first thread that fails, so the threads before it have the message and the rest do not.",
            positionals: [
              {
                name: "message",
                description: "The message to send",
                required: true,
              },
            ],
            options: {
              thread: {
                type: "string",
                description: "A thread to send to; repeat for each thread",
                required: true,
                repeatable: true,
              },
              mode: {
                type: "enum",
                values: MODES,
                default: "queue-if-active",
                description:
                  "Queue behind a running turn, or steer it into the running turn",
              },
              json: {
                type: "boolean",
                description: "Emit machine-readable JSON",
              },
            },
            async run(input) {
              const mode = input.options.mode;
              if (!isMode(mode)) {
                throw new CliError(`Unknown mode: ${mode}`, {
                  code: "invalid_value",
                });
              }
              const threadIds = [...new Set(input.options.thread)];
              const results = [];
              for (const threadId of threadIds) {
                try {
                  const response = await ctx.threads.send(
                    threadId,
                    input.positionals.message,
                    { mode },
                  );
                  results.push({ threadId, delivery: response.delivery });
                } catch (error: unknown) {
                  const delivered = results.map((result) => result.threadId);
                  throw new CliError(
                    `Failed to send to ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
                    {
                      code: "partial_send",
                      hint:
                        delivered.length === 0
                          ? "No thread received the message."
                          : `Already sent to ${delivered.join(", ")}; resend only to the remaining threads.`,
                    },
                  );
                }
              }
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ results })
                  : results
                      .map(
                        (result) =>
                          `${result.delivery === "queued" ? "Queued for" : "Sent to"} ${result.threadId}`,
                      )
                      .join("\n"),
              };
            },
          }),
        },
      }),
    );
  },
});
