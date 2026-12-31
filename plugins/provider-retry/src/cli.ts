import type { RetryDiagnostic } from "../contract.js";
import type { Cli, Client, Threads } from "@get-bb/plugin";
import {
  CliError,
  cliCommand,
  defineCli,
  type CliContext,
  type CliResult,
} from "@get-bb/plugin/server";
import {
  findQueuedRetry,
  listQueuedRetries,
  type QueuedRetry,
} from "./queued-retries.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const THREAD_ID_POSITIONAL = {
  name: "thread-id",
  description: "Thread whose pending retry to act on; defaults to this thread",
} as const;

function textQueuedRetry(queued: QueuedRetry): string {
  const retry =
    queued.sendAt === null
      ? "pending"
      : `retrying ${new Date(queued.sendAt).toISOString()}`;
  return `${queued.threadId}\t${queued.id}\t${retry}`;
}

function requiredThreadId(
  requested: string | undefined,
  context: CliContext,
  command: "cancel" | "retry" | "explain",
): string {
  const threadId = requested ?? context.threadId;
  if (threadId === undefined) {
    throw new CliError(
      `A thread id is required: bb provider-retry ${command} <thread-id>`,
      { code: "missing_thread_id", exitCode: 2 },
    );
  }
  return threadId;
}

async function act(
  queue: Client<typeof Threads>["queue"],
  threadId: string,
  json: boolean,
  command: "cancel" | "retry",
): Promise<CliResult> {
  const queued = await findQueuedRetry(queue, threadId);
  if (queued === null) {
    throw new CliError(`No pending provider retry exists for ${threadId}.`, {
      code: "no_pending_retry",
      hint: "Run `bb provider-retry status` for the threads with a pending retry.",
    });
  }
  if (command === "cancel") await queue.cancel(queued);
  else await queue.send(queued);
  if (json) {
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ ok: true, threadId, queuedMessageId: queued.id }, null, 2)}\n`,
    };
  }
  return {
    exitCode: 0,
    stdout:
      command === "cancel"
        ? `Cancelled provider retry for ${threadId}.\n`
        : `Retrying ${threadId} now.\n`,
  };
}

export function registerProviderRetryCli(
  cli: Client<typeof Cli>,
  queue: Client<typeof Threads>["queue"],
  getDecision: (threadId: string) => Promise<RetryDiagnostic | null>,
  requireViewer: (threadId: string) => Promise<void>,
): void {
  cli.register(
    defineCli({
      name: "provider-retry",
      access: "everyone",
      summary: "Manage pending automatic provider retries",
      description:
        "A pending retry is an ordinary durable queued row: cancel deletes it, retry sends it now instead of waiting for its window.",
      usageErrorExitCode: 2,
      commands: {
        status: cliCommand({
          summary: "Show pending automatic provider retries",
          positionals: [
            {
              name: "thread-id",
              description:
                "Thread to scope the listing to; defaults to this thread, and lists every thread outside one",
            },
          ],
          options: { json: JSON_OPTION },
          async run(input, context) {
            const threadId =
              input.positionals["thread-id"] ?? context.threadId ?? null;
            const queued = await listQueuedRetries(
              queue,
              threadId === null ? undefined : threadId,
            );
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: `${JSON.stringify({ retries: queued }, null, 2)}\n`,
              };
            }
            return {
              exitCode: 0,
              stdout:
                queued.length === 0
                  ? "No provider retries are pending.\n"
                  : `${queued.map(textQueuedRetry).join("\n")}\n`,
            };
          },
        }),
        explain: cliCommand({
          summary: "Explain the last automatic retry decision for a thread",
          positionals: [THREAD_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          async run(input, context) {
            const threadId = requiredThreadId(
              input.positionals["thread-id"],
              context,
              "explain",
            );
            await requireViewer(threadId);
            const diagnostic = await getDecision(threadId);
            if (input.options.json)
              return {
                exitCode: 0,
                stdout: `${JSON.stringify({ threadId, diagnostic }, null, 2)}\n`,
              };
            if (diagnostic === null)
              return {
                exitCode: 0,
                stdout: `No automatic retry decision recorded for ${threadId}.\n`,
              };
            const { decision, availability } = diagnostic;
            return {
              exitCode: 0,
              stdout: `${threadId}: ${decision.kind === "retry" ? `Scheduled for ${new Date(decision.sendAt).toISOString()}` : "Skipped"}: ${decision.reason}${availability.kind === "unavailable" ? ` (${availability.reason})` : ""}.\n`,
            };
          },
        }),
        cancel: cliCommand({
          summary: "Cancel a pending automatic provider retry",
          positionals: [THREAD_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: (input, context) =>
            act(
              queue,
              requiredThreadId(
                input.positionals["thread-id"],
                context,
                "cancel",
              ),
              input.options.json,
              "cancel",
            ),
        }),
        retry: cliCommand({
          summary: "Send a pending provider retry now instead of waiting",
          positionals: [THREAD_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: (input, context) =>
            act(
              queue,
              requiredThreadId(
                input.positionals["thread-id"],
                context,
                "retry",
              ),
              input.options.json,
              "retry",
            ),
        }),
      },
    }),
  );
}
