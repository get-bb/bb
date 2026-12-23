import { Command } from "commander";
import { action } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import { outputJson } from "../../command-result.js";
import { requireThreadIdOrSelf } from "../helpers.js";

interface ThreadSteerBaseOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadSteerEditOptions extends ThreadSteerBaseOptions {
  message: string;
}

function parseRequestSequence(raw: string): number {
  if (!/^\d+$/u.test(raw)) {
    throw new Error("requestSequence must be a non-negative integer");
  }
  return Number.parseInt(raw, 10);
}

export function registerSteerCommands(
  parent: Command,
  getUrl: () => string,
): void {
  const steer = parent
    .command("steer")
    .description("Manage pending steer messages on a running thread");

  steer
    .command("cancel <requestSequence> [id]")
    .description("Cancel a pending steer and return its input")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          rawSequence: string,
          id: string | undefined,
          opts: ThreadSteerBaseOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const requestSequence = parseRequestSequence(rawSequence);
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.cancelPendingSteer({ threadId, requestSequence });
          if (outputJson(opts, result)) {
            return;
          }
          console.log(
            `Canceled pending steer #${requestSequence} on ${threadId}`,
          );
        },
      ),
    );

  steer
    .command("edit <requestSequence> [id]")
    .description("Replace a pending steer with updated text")
    .requiredOption("-m, --message <text>", "Replacement steer text")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          rawSequence: string,
          id: string | undefined,
          opts: ThreadSteerEditOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const requestSequence = parseRequestSequence(rawSequence);
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.editPendingSteer({
            threadId,
            requestSequence,
            input: [{ type: "text", text: opts.message, mentions: [] }],
          });
          if (outputJson(opts, result)) {
            return;
          }
          console.log(
            `Edited pending steer #${requestSequence} on ${threadId} (${result.delivery})`,
          );
        },
      ),
    );

  steer
    .command("force <requestSequence> [id]")
    .description(
      "Interrupt the running turn and immediately send a pending steer",
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          rawSequence: string,
          id: string | undefined,
          opts: ThreadSteerBaseOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const requestSequence = parseRequestSequence(rawSequence);
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.forcePendingSteer({ threadId, requestSequence });
          if (outputJson(opts, result)) {
            return;
          }
          console.log(
            `Force-sent pending steer #${requestSequence} on ${threadId} (${result.delivery})`,
          );
        },
      ),
    );
}
