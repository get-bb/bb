import { Command } from "commander";
import {
  parsePendingSteerRequestSequence,
  type CancelPendingSteerResponse,
  type SendMessageResponse,
} from "@bb/server-contract";
import { action } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import { outputJson } from "../../command-result.js";
import { requireThreadIdOrSelf } from "../helpers.js";
import { promptTextInput } from "./helpers.js";

interface ThreadSteerBaseOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadSteerEditOptions extends ThreadSteerBaseOptions {
  message: string;
}

function requireRequestSequence(raw: string): number {
  const value = parsePendingSteerRequestSequence(raw);
  if (value === null) {
    throw new Error("requestSequence must be a non-negative integer");
  }
  return value;
}

type PendingSteerCommandResult =
  | CancelPendingSteerResponse
  | SendMessageResponse;

function registerSteerSubcommand<TOptions extends ThreadSteerBaseOptions>(
  parent: Command,
  getUrl: () => string,
  spec: {
    name: string;
    description: string;
    configure?: (command: Command) => Command;
    run: (
      sdk: ReturnType<typeof createCliBbSdk>,
      args: { threadId: string; requestSequence: number; opts: TOptions },
    ) => Promise<PendingSteerCommandResult>;
    summarize: (args: {
      threadId: string;
      requestSequence: number;
      result: PendingSteerCommandResult;
    }) => string;
  },
): void {
  const command = parent
    .command(`${spec.name} <requestSequence> [id]`)
    .description(spec.description);
  spec.configure?.(command);
  command
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (rawSequence: string, id: string | undefined, opts: TOptions) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const requestSequence = requireRequestSequence(rawSequence);
          const result = await spec.run(createCliBbSdk(getUrl()), {
            threadId,
            requestSequence,
            opts,
          });
          if (outputJson(opts, result)) {
            return;
          }
          console.log(spec.summarize({ threadId, requestSequence, result }));
        },
      ),
    );
}

export function registerSteerCommands(
  parent: Command,
  getUrl: () => string,
): void {
  const steer = parent
    .command("steer")
    .description("Manage pending steer messages on a running thread");

  registerSteerSubcommand<ThreadSteerBaseOptions>(steer, getUrl, {
    name: "cancel",
    description: "Cancel a pending steer and return its input",
    run: (sdk, { threadId, requestSequence }) =>
      sdk.threads.cancelPendingSteer({ threadId, requestSequence }),
    summarize: ({ threadId, requestSequence }) =>
      `Canceled pending steer #${requestSequence} on ${threadId}`,
  });

  registerSteerSubcommand<ThreadSteerEditOptions>(steer, getUrl, {
    name: "edit",
    description: "Replace a pending steer with updated text",
    configure: (command) =>
      command.requiredOption("-m, --message <text>", "Replacement steer text"),
    run: (sdk, { threadId, requestSequence, opts }) =>
      sdk.threads.editPendingSteer({
        threadId,
        requestSequence,
        input: [promptTextInput(opts.message)],
      }),
    summarize: ({ threadId, requestSequence, result }) =>
      `Edited pending steer #${requestSequence} on ${threadId} (${"delivery" in result ? result.delivery : "ok"})`,
  });

  registerSteerSubcommand<ThreadSteerBaseOptions>(steer, getUrl, {
    name: "force",
    description:
      "Interrupt the running turn and immediately send a pending steer",
    run: (sdk, { threadId, requestSequence }) =>
      sdk.threads.forcePendingSteer({ threadId, requestSequence }),
    summarize: ({ threadId, requestSequence, result }) =>
      `Force-sent pending steer #${requestSequence} on ${threadId} (${"delivery" in result ? result.delivery : "ok"})`,
  });
}
