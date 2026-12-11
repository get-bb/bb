import { Command } from "commander";
import { randomUUID } from "node:crypto";
import {
  threadVisibilitySchema,
  type PermissionMode,
  type ReasoningLevel,
  type ServiceTier,
  type ThreadParentNotifications,
  type ThreadVisibility,
} from "@bb/domain";
import { threadEnvironmentUnavailableApiErrorSchema } from "@bb/server-contract";
import { action, CliExitError } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import { outputJson, reportOperation } from "../../command-result.js";
import {
  requireTextInput,
  resolveTextInput,
  TEXT_FILE_HELP_SUFFIX,
} from "../../text-input.js";
import {
  BbHttpError,
  type ThreadRetryResult,
  type ThreadSendResult,
} from "@bb/sdk";
import type { QueuedMessageWaitingOn } from "@bb/domain";
import {
  collectOption,
  confirmDestructiveAction,
  parseReasoningLevel,
  prependErrorContext,
  requireThreadIdOrSelf,
} from "../helpers.js";
import {
  resolveExplicitIdFlag,
  resolveSenderThreadId,
} from "../../context-env.js";
import {
  parseParentNotifications,
  parsePermissionMode,
  parseServiceTier,
  SERVICE_TIER_HELP,
  PARENT_NOTIFICATIONS_HELP,
  PERMISSION_MODE_HELP,
  PLAN_HELP,
  buildPromptInputs,
  uploadClientAttachmentInputs,
} from "./helpers.js";
import { SEND_AT_HELP, parseSendAt } from "./send-time.js";

interface ThreadUpdateCommandOptions {
  self?: boolean;
  json?: boolean;
  title?: string;
  parentThread?: string;
  clearParentThread?: boolean;
  section?: string;
  clearSection?: boolean;
  model?: string;
  reasoningLevel?: string;
  visibility?: string;
  parentNotifications?: string;
}

interface ThreadArchiveCommandOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadUnarchiveCommandOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadRestoreEnvironmentCommandOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadPinCommandOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadRegenerateTitleCommandOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadDeleteCommandOptions {
  confirmChildThreads?: boolean;
  yes?: boolean;
  json?: boolean;
}

interface ThreadTellCommandOptions {
  json?: boolean;
  messageFile?: string;
  model?: string;
  permissionMode?: string;
  reasoningLevel?: string;
  serviceTier?: string;
  mode?: string;
  plan?: boolean;
  file?: string[];
  image?: string[];
  sendAt?: string;
  compactFirst?: boolean;
}

interface ThreadActionOptions {
  self?: boolean;
  json?: boolean;
}

interface ThreadMcpSignInOptions extends ThreadActionOptions {
  server: string;
  scope?: string;
  callbackUrlFile?: string;
  status?: boolean;
}

interface ThreadRetryCommandOptions {
  self?: boolean;
  json?: boolean;
  turn?: string;
  sendAt?: string;
  reason?: string;
}

interface ThreadEditMessageCommandOptions {
  expectedRequestSequence?: string;
  json?: boolean;
  message?: string;
  messageFile?: string;
  self?: boolean;
}

type ThreadTellDeliveryMode = "auto" | "queue" | "steer" | "steer-if-supported";

interface PostThreadMessageArgs {
  getUrl: () => string;
  threadId: string;
  message: string;
  mode: ThreadTellDeliveryMode;
  model?: string;
  permissionMode?: PermissionMode;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: ServiceTier;
  senderThreadId?: string;
  plan?: boolean;
  files?: readonly string[];
  images?: readonly string[];
  sendAt?: number;
  compactFirst: boolean;
}

// The server's own answer plus the mode we asked for. `sendAt` used to be
// echoed back here so the outcome line could name the time; the queued arm of
// the response now carries it, along with the reason, so the CLI no longer
// has to reconstruct what happened from the flags it sent.
type PostThreadMessageResult = ThreadSendResult & {
  mode: ThreadTellDeliveryMode;
};

interface ThreadUpdateBody {
  title?: string;
  sectionId?: string | null;
  parentThreadId?: string | null;
  model?: string;
  reasoningLevel?: ReasoningLevel;
  visibility?: ThreadVisibility;
  parentNotifications?: ThreadParentNotifications;
}

export function registerActionsCommands(
  parent: Command,
  getUrl: () => string,
): void {
  parent
    .command("update [id]")
    .description("Update a thread")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .option("--title <title>", "Set the thread title")
    .option("--parent-thread <id>", "Set the parent thread id")
    .option("--clear-parent-thread", "Clear the parent thread id")
    .option("--section <id>", "Move the thread into a section")
    .option("--clear-section", "Remove the thread from its section")
    .option(
      "--model <model>",
      "Set the sticky model applied on the thread's next turn",
    )
    .option(
      "--reasoning-level <level>",
      "Set the sticky reasoning level applied on the thread's next turn: low, medium, high, xhigh, max (provider-dependent)",
    )
    .option("--visibility <visibility>", "Thread visibility: visible or hidden")
    .option("--parent-notifications <value>", PARENT_NOTIFICATIONS_HELP)
    .action(
      action(
        async (id: string | undefined, opts: ThreadUpdateCommandOptions) => {
          if (opts.parentThread && opts.clearParentThread) {
            throw new Error(
              "Cannot combine --parent-thread with --clear-parent-thread.",
            );
          }
          if (opts.section && opts.clearSection) {
            throw new Error("Cannot combine --section with --clear-section.");
          }
          const reasoningLevel = parseReasoningLevel(opts.reasoningLevel);
          const visibility =
            opts.visibility === undefined
              ? undefined
              : threadVisibilitySchema.parse(opts.visibility);
          const parentNotifications = parseParentNotifications(
            opts.parentNotifications,
          );
          if (
            !opts.parentThread &&
            !opts.clearParentThread &&
            !opts.section &&
            !opts.clearSection &&
            !opts.title &&
            !opts.model &&
            !reasoningLevel &&
            !visibility &&
            !parentNotifications
          ) {
            throw new Error(
              "No changes requested. Provide --title, --parent-thread, --clear-parent-thread, --section, --clear-section, --model, --reasoning-level, --visibility, or --parent-notifications.",
            );
          }

          const threadId = requireThreadIdOrSelf(id, opts);
          const parentThreadId = resolveExplicitIdFlag({
            flagName: "--parent-thread",
            value: opts.parentThread,
          });
          const body: ThreadUpdateBody = {};
          if (opts.title) {
            body.title = opts.title;
          }
          if (parentThreadId) {
            body.parentThreadId = parentThreadId;
          } else if (opts.clearParentThread) {
            body.parentThreadId = null;
          }
          if (opts.section) {
            body.sectionId = resolveExplicitIdFlag({
              flagName: "--section",
              value: opts.section,
            });
          } else if (opts.clearSection) {
            body.sectionId = null;
          }
          if (opts.model) {
            body.model = opts.model;
          }
          if (reasoningLevel) {
            body.reasoningLevel = reasoningLevel;
          }
          if (visibility) {
            body.visibility = visibility;
          }
          if (parentNotifications) {
            body.parentNotifications = parentNotifications;
          }

          const sdk = createCliBbSdk(getUrl());
          const thread = await sdk.threads.update({ threadId, ...body });
          if (outputJson(opts, thread)) return;
          console.log(`Thread ${thread.id} updated`);
          if (opts.title) {
            console.log(`Title: ${thread.title ?? "<untitled>"}`);
          }
          if (opts.parentThread || opts.clearParentThread) {
            console.log(
              thread.parentThreadId
                ? `Parent: ${thread.parentThreadId}`
                : "No parent thread",
            );
          }
          if (opts.section || opts.clearSection) {
            console.log(
              thread.sectionId ? `Section: ${thread.sectionId}` : "No section",
            );
          }
          if (opts.model) {
            console.log(`Model: ${opts.model}`);
          }
          if (reasoningLevel) {
            console.log(`Reasoning level: ${reasoningLevel}`);
          }
          if (visibility) {
            console.log(`Visibility: ${visibility}`);
          }
          if (parentNotifications) {
            console.log(`Parent notifications: ${parentNotifications}`);
          }
        },
      ),
    );

  parent
    .command("archive [id]")
    .description("Archive a thread")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (id: string | undefined, opts: ThreadArchiveCommandOptions) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          let archivedThreadIds: string[];
          try {
            archivedThreadIds = (await sdk.threads.archive({ threadId }))
              .archivedThreadIds;
          } catch (err: unknown) {
            throw prependErrorContext(
              `Failed to archive thread ${threadId}`,
              err,
            );
          }
          const alreadyArchived = !archivedThreadIds.includes(threadId);
          const { archivedAt } = await sdk.threads.get({ threadId });
          if (
            outputJson(opts, {
              ok: true,
              threadId,
              alreadyArchived,
              archivedAt,
              archivedThreadIds,
            })
          ) {
            return;
          }
          const headline = !alreadyArchived
            ? `Thread ${threadId} archived`
            : archivedAt === null
              ? `Thread ${threadId} was already archived`
              : `Thread ${threadId} was already archived at ${new Date(archivedAt).toLocaleString()}`;
          const cascadedCount = archivedThreadIds.filter(
            (archivedId) => archivedId !== threadId,
          ).length;
          if (cascadedCount === 0) {
            console.log(headline);
            return;
          }
          console.log(
            `${headline} (${cascadedCount} related thread${cascadedCount === 1 ? "" : "s"} ${alreadyArchived ? "" : "also "}archived)`,
          );
        },
      ),
    );

  parent
    .command("unarchive [id]")
    .description("Unarchive a thread")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (id: string | undefined, opts: ThreadUnarchiveCommandOptions) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          await sdk.threads.unarchive({ threadId });
          if (outputJson(opts, { ok: true, threadId })) return;
          console.log(`Thread ${threadId} unarchived`);
        },
      ),
    );

  parent
    .command("restore-environment [id]")
    .description(
      "Restore a thread's destroyed environment, when its environment provider supports restoring",
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          id: string | undefined,
          opts: ThreadRestoreEnvironmentCommandOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          let thread;
          try {
            thread = await sdk.threads.restoreEnvironment({ threadId });
          } catch (err: unknown) {
            throw prependErrorContext(
              `Failed to restore the environment for thread ${threadId}`,
              err,
            );
          }
          if (outputJson(opts, thread)) return;
          console.log(
            `Thread ${threadId} is restoring its environment (status: ${thread.status})`,
          );
        },
      ),
    );

  for (const { name, description, done } of [
    { name: "pin", description: "Pin a thread", done: "pinned" },
    { name: "unpin", description: "Unpin a thread", done: "unpinned" },
  ] as const) {
    parent
      .command(`${name} [id]`)
      .description(description)
      .option("--self", "Target the current thread (from BB_THREAD_ID)")
      .option("--json", "Print machine-readable JSON output")
      .action(
        action(
          async (id: string | undefined, opts: ThreadPinCommandOptions) => {
            const threadId = requireThreadIdOrSelf(id, opts);
            const sdk = createCliBbSdk(getUrl());
            const thread = await sdk.threads[name]({ threadId });
            if (outputJson(opts, thread)) return;
            console.log(`Thread ${thread.id} ${done}`);
          },
        ),
      );
  }

  parent
    .command("regenerate-title [id]")
    .description(
      "Replace a thread's title with one generated from its task and latest messages",
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          id: string | undefined,
          opts: ThreadRegenerateTitleCommandOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          let thread;
          try {
            thread = await sdk.threads.experimental_regenerateTitle({
              threadId,
            });
          } catch (err: unknown) {
            throw prependErrorContext(
              `Failed to regenerate the title of thread ${threadId}`,
              err,
            );
          }
          if (outputJson(opts, thread)) return;
          console.log(`Thread ${thread.id} titled "${thread.title}"`);
        },
      ),
    );

  parent
    .command("delete <id>")
    .description("Delete a thread permanently")
    .option("--yes", "Skip the confirmation prompt")
    .option(
      "--confirm-child-threads",
      "Confirm deleting a thread with child threads",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ThreadDeleteCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        try {
          const thread = await sdk.threads.get({ threadId: id });

          if (!opts.yes) {
            const confirmed = await confirmDestructiveAction(
              `Delete thread "${thread.title ?? thread.titleFallback ?? thread.id}" permanently? This cannot be undone.`,
            );
            if (!confirmed) {
              console.log(`Thread ${id} deletion cancelled`);
              return;
            }
          }

          await sdk.threads.delete({
            threadId: id,
            childThreadsConfirmed: opts.confirmChildThreads === true,
          });
        } catch (err: unknown) {
          throw prependErrorContext(`Failed to delete thread ${id}`, err);
        }
        if (outputJson(opts, { ok: true, threadId: id })) return;
        console.log(`Thread ${id} deleted`);
      }),
    );

  parent
    .command("edit-message [id]")
    .description("Replace an accepted user message and rerun from that point")
    .option("--message <text>", "Replacement message text")
    .option(
      "--message-file <path>",
      `Read the replacement message from a file; ${TEXT_FILE_HELP_SUFFIX}`,
    )
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option(
      "--expected-request-sequence <sequence>",
      "Edit the message at this event sequence (default: the latest editable message)",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          id: string | undefined,
          opts: ThreadEditMessageCommandOptions,
        ) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const message = await requireTextInput({
            file: opts.messageFile,
            fileLabel: "--message-file",
            inline: opts.message,
            inlineLabel: "--message <text>",
          });
          const sdk = createCliBbSdk(getUrl());
          const expectedRequestSequence =
            opts.expectedRequestSequence === undefined
              ? undefined
              : Number(opts.expectedRequestSequence);
          if (
            expectedRequestSequence !== undefined &&
            (!Number.isInteger(expectedRequestSequence) ||
              expectedRequestSequence < 0)
          ) {
            throw new Error(
              "--expected-request-sequence must be a non-negative integer.",
            );
          }
          const senderThreadId = resolveSenderThreadId(threadId);
          const result = await sdk.threads.editMessage({
            threadId,
            operationId: randomUUID(),
            ...(expectedRequestSequence !== undefined
              ? { expectedRequestSequence }
              : {}),
            input: buildPromptInputs({ message }),
            ...(senderThreadId !== undefined ? { senderThreadId } : {}),
          });
          if (outputJson(opts, { threadId, ...result })) {
            return;
          }
          console.log(
            `Thread ${threadId} message replaced; file changes were kept`,
          );
        },
      ),
    );

  parent
    .command("tell <id> [message]")
    .aliases(["message", "send"])
    .description("Send a follow-up message to a thread")
    .option(
      "--message-file <path>",
      `Read the message from a file instead of [message]; ${TEXT_FILE_HELP_SUFFIX}`,
    )
    .option("--json", "Print machine-readable JSON output")
    .option("--model <model>", "Model ID for this message")
    .option("--service-tier <tier>", SERVICE_TIER_HELP)
    .option(
      "--reasoning-level <level>",
      "Reasoning level id the model lists: low, medium, high, xhigh, max, or a provider-specific id",
    )
    .option("--permission-mode <mode>", PERMISSION_MODE_HELP)
    .option(
      "--mode <mode>",
      "Message mode: steer (default from a person), steer-if-supported (default from an agent thread: joins a live turn without interrupting running work), queue, or auto (steer a live turn, else start one)",
    )
    .option("--send-at <when>", SEND_AT_HELP)
    .option(
      "--compact-first",
      "Compact the idle thread's context first, then send this message when compaction finishes",
    )
    .option("--plan", PLAN_HELP)
    .option(
      "--file <path>",
      "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)",
      collectOption,
      [],
    )
    .option(
      "--image <path>",
      "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)",
      collectOption,
      [],
    )
    .action(
      action(
        async (
          id: string,
          inlineMessage: string | undefined,
          opts: ThreadTellCommandOptions,
        ) => {
          const message = await requireTextInput({
            file: opts.messageFile,
            fileLabel: "--message-file",
            inline: inlineMessage,
            inlineLabel: "<message>",
          });
          const senderThreadId = resolveSenderThreadId(id);
          const response = await postThreadMessage({
            getUrl,
            threadId: id,
            message,
            mode: resolveThreadMessageMode(opts.mode, senderThreadId),
            model: opts.model,
            permissionMode: parsePermissionMode(opts.permissionMode),
            reasoningLevel: parseReasoningLevel(opts.reasoningLevel),
            serviceTier: parseServiceTier(opts.serviceTier),
            senderThreadId,
            plan: opts.plan,
            files: opts.file,
            images: opts.image,
            ...(opts.sendAt === undefined
              ? {}
              : { sendAt: parseSendAt(opts.sendAt) }),
            compactFirst: opts.compactFirst === true,
          });
          if (outputJson(opts, { threadId: id, ...response })) return;
          console.log(
            opts.compactFirst === true &&
              response.delivery === "queued" &&
              response.queuedMessage.waitingOn?.kind === "thread-busy"
              ? `Thread ${id} compacting; the message sends when compaction finishes`
              : describeThreadTellOutcome(id, response),
          );
        },
      ),
    );

  parent
    .command("retry [id]")
    .description("Retry the failed turn on a thread")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option(
      "--turn <requestId>",
      "Retry this turn request id specifically; fails when it is not the thread's failed turn",
    )
    .option("--send-at <when>", SEND_AT_HELP)
    .option(
      "--reason <text>",
      "Why it is being retried, shown on the queued row",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (id: string | undefined, opts: ThreadRetryCommandOptions) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          const response = await sdk.threads.retry({
            threadId,
            ...(opts.turn === undefined ? {} : { turnRequestId: opts.turn }),
            ...(opts.sendAt === undefined
              ? {}
              : { sendAt: parseSendAt(opts.sendAt) }),
            ...(opts.reason === undefined ? {} : { reason: opts.reason }),
          });
          if (outputJson(opts, { threadId, ...response })) return;
          console.log(describeThreadRetryOutcome(threadId, response));
        },
      ),
    );

  parent
    .command("stop [id]")
    .description("Stop work and release the loaded agent runtime")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string | undefined, opts: ThreadActionOptions) => {
        const threadId = requireThreadIdOrSelf(id, opts);
        const result = await createCliBbSdk(getUrl()).threads.stop({
          threadId,
        });
        reportOperation(
          opts,
          { ...result, threadId },
          {
            complete: `Thread ${threadId} stopped`,
            inProgress: `Thread ${threadId} is still stopping; check it with bb thread show ${threadId}`,
          },
        );
      }),
    );

  for (const { name, description, method, done } of [
    {
      name: "compact",
      description: "Request compaction of an idle or errored thread's context",
      method: "compact",
      done: "compacted its context",
    },
    {
      name: "clear",
      description: "Clear model context for an idle or failed thread",
      method: "clearContext",
      done: "context cleared",
    },
    {
      name: "cancel-plan",
      description: "Ask the provider to exit the active Plan mode",
      method: "cancelPlan",
      done: "exited Plan mode",
    },
    {
      name: "clear-goal",
      description: "Ask the provider to clear the thread's Goal",
      method: "clearGoal",
      done: "cleared its Goal",
    },
  ] as const) {
    parent
      .command(`${name} [id]`)
      .description(description)
      .option("--self", "Target the current thread (from BB_THREAD_ID)")
      .option("--json", "Print machine-readable JSON output")
      .action(
        action(async (id: string | undefined, opts: ThreadActionOptions) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          const result = await sdk.threads[method]({ threadId });
          reportOperation(
            opts,
            { ...result, threadId },
            {
              complete: `Thread ${threadId} ${done}`,
              inProgress:
                method === "compact"
                  ? `Thread ${threadId} context compaction requested`
                  : `Thread ${threadId} ${done}; the provider is still finishing`,
            },
          );
        }),
      );
  }

  parent
    .command("mcp-sign-in [id]")
    .description(
      "Sign in to an MCP server that the thread's agent says needs it",
    )
    .requiredOption(
      "--server <name>",
      "MCP server name, as the notice names it",
    )
    .option(
      "--scope <id>",
      "Registration scope from the notice, when the agent registers this server name in more than one scope",
    )
    .option(
      "--callback-url-file <path>",
      "Finish with the address the browser ended on, read from a file; use - to read stdin, so it stays out of shell history",
    )
    .option("--status", "Report whether the sign-in has finished")
    .option("--self", "Target the current thread (from BB_THREAD_ID)")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string | undefined, opts: ThreadMcpSignInOptions) => {
        const threadId = requireThreadIdOrSelf(id, opts);
        const server = opts.server.trim();
        const scope = opts.scope?.trim() || null;
        const sdk = createCliBbSdk(getUrl());
        const callbackUrl = await resolveTextInput({
          file: opts.callbackUrlFile,
          fileLabel: "--callback-url-file",
          inline: undefined,
          inlineLabel: "--callback-url-file",
        });
        if (callbackUrl !== undefined || opts.status === true) {
          const result = await sdk.threads.experimental_mcpSignIn.complete({
            threadId,
            server,
            scope,
            ...(callbackUrl === undefined
              ? {}
              : { callbackUrl: callbackUrl.trim() }),
          });
          if (outputJson(opts, { ...result, threadId, server })) {
            return;
          }
          console.log(
            result.signedIn
              ? `Signed in to ${server} on thread ${threadId}`
              : `Not signed in to ${server} yet`,
          );
          return;
        }
        const result = await sdk.threads.experimental_mcpSignIn.start({
          threadId,
          server,
          scope,
        });
        if (outputJson(opts, { ...result, threadId, server })) {
          return;
        }
        if (result.authorizationUrl === null) {
          console.log(`Already signed in to ${server} on thread ${threadId}`);
          return;
        }
        console.log(result.authorizationUrl);
        console.log(mcpSignInNextSteps({ threadId, server, scope }));
      }),
    );
}

const SAFE_SHELL_ARG = /^[\w@%+=:,./-]+$/u;

function shellArg(value: string): string {
  if (SAFE_SHELL_ARG.test(value)) return value;
  return process.platform === "win32"
    ? `'${value.replaceAll("'", "''")}'`
    : `'${value.replaceAll("'", "'\\''")}'`;
}

function clipboardPasteCommand(): string {
  if (process.platform === "darwin") return "pbpaste";
  if (process.platform === "win32") return "Get-Clipboard";
  return "wl-paste";
}

function mcpSignInNextSteps(args: {
  threadId: string;
  server: string;
  scope: string | null;
}): string {
  const command = [
    "bb thread mcp-sign-in",
    shellArg(args.threadId),
    "--server",
    shellArg(args.server),
    ...(args.scope === null ? [] : ["--scope", shellArg(args.scope)]),
  ].join(" ");
  return [
    "Open the address above and approve access.",
    `If the browser runs on the thread's machine, sign-in finishes on its own. Check with:`,
    `  ${command} --status`,
    "Otherwise copy the address the browser ended on (the page may not load), then either pipe it from the clipboard:",
    `  ${clipboardPasteCommand()} | ${command} --callback-url-file -`,
    "or save it to a file and run:",
    `  ${command} --callback-url-file callback-url.txt`,
  ].join("\n");
}

async function postThreadMessage(
  args: PostThreadMessageArgs,
): Promise<PostThreadMessageResult> {
  const sdk = createCliBbSdk(args.getUrl());
  const input = await uploadClientAttachmentInputs({
    input: buildPromptInputs({
      message: args.message,
      plan: args.plan,
      files: args.files,
      images: args.images,
    }),
    resolveProjectId: async () =>
      (await sdk.threads.get({ threadId: args.threadId })).projectId,
    sdk,
  });
  let response: ThreadSendResult;
  try {
    response = await sdk.threads.send({
      threadId: args.threadId,
      input,
      mode:
        args.mode === "steer"
          ? "steer-if-active"
          : args.mode === "queue"
            ? "queue-if-active"
            : args.mode,
      ...(args.model ? { model: args.model } : {}),
      ...(args.permissionMode ? { permissionMode: args.permissionMode } : {}),
      ...(args.reasoningLevel ? { reasoningLevel: args.reasoningLevel } : {}),
      ...(args.serviceTier ? { serviceTier: args.serviceTier } : {}),
      ...(args.senderThreadId ? { senderThreadId: args.senderThreadId } : {}),
      ...(args.sendAt === undefined ? {} : { sendAt: args.sendAt }),
      ...(args.compactFirst ? { compactFirst: true } : {}),
    });
  } catch (error: unknown) {
    throw await withRestoreEnvironmentHint(sdk, args.threadId, error);
  }
  return { ...response, mode: args.mode };
}

async function withRestoreEnvironmentHint(
  sdk: ReturnType<typeof createCliBbSdk>,
  threadId: string,
  error: unknown,
): Promise<unknown> {
  if (!(error instanceof BbHttpError)) return error;
  const parsed = threadEnvironmentUnavailableApiErrorSchema.safeParse(
    error.body,
  );
  if (!parsed.success || parsed.data.details.reason !== "destroyed") {
    return error;
  }
  const thread = await sdk.threads.get({ threadId }).catch(() => null);
  if (thread === null) return error;
  return new CliExitError(error.message, 1, {
    code: parsed.data.code,
    hint: thread.canRestoreEnvironment
      ? `Its environment was removed. Restore it with \`bb thread restore-environment ${threadId}\`, then send again.`
      : "Its environment was removed and its provider cannot restore it. Start a new thread to continue.",
  });
}

function describeThreadTellOutcome(
  threadId: string,
  response: PostThreadMessageResult,
): string {
  if (response.delivery === "queued") {
    // The server says WHY it is waiting, so the CLI does not have to guess
    // from the flags it happened to send. `bb thread queue list` shows the
    // same reason for the row afterwards.
    return `Thread ${threadId} message queued (${describeQueueWait(response.queuedMessage)}); it dispatches when that clears`;
  }
  if (response.mode === "steer") return `Thread ${threadId} steered`;
  if (response.mode === "steer-if-supported") {
    return `Thread ${threadId} messaged; a running turn takes it without interrupting the agent's work`;
  }
  return `Thread ${threadId} updated`;
}

/**
 * What the retry did. A retry is a dispatch like any other, so it either went
 * or is waiting — and when it is waiting the server says why, exactly as `tell`
 * reports a queued send.
 */
function describeThreadRetryOutcome(
  threadId: string,
  response: ThreadRetryResult,
): string {
  const turn = `turn ${response.turnRequestId} (attempt ${response.attempt})`;
  return response.delivery === "queued"
    ? `Thread ${threadId} retry of ${turn} queued (${describeQueueWait(response)}); it dispatches when that clears`
    : `Thread ${threadId} retrying ${turn}`;
}

/** One short phrase for a queued row's wait, shared by `tell` and `queue`. */
export function describeQueueWait(row: {
  sendAt: number | null;
  waitingOn: QueuedMessageWaitingOn | null;
}): string {
  const waitingOn = row.waitingOn ?? { kind: "thread-busy" as const };
  switch (waitingOn.kind) {
    case "time":
      return row.sendAt === null
        ? "scheduled"
        : `scheduled for ${new Date(row.sendAt).toLocaleString()}`;
    case "thread-busy":
      return "waiting for the current turn to finish";
    case "stopping":
      return "sending once the thread finishes stopping";
    case "turn-starting":
      return "waiting for the current turn to start";
    case "provisioning":
      return "waiting for the environment";
    case "host-offline":
      return `waiting for ${waitingOn.hostName} to reconnect`;
    case "interaction":
      return "waiting for a pending interaction";
    case "app-update":
      return "sending after bb restarts to update";
    case "plugin":
      return `${waitingOn.pluginId}: ${waitingOn.reason}`;
    case "superseded":
      return "not sent: a newer message was sent after it";
  }
}

function resolveThreadMessageMode(
  value: string | undefined,
  senderThreadId: string | undefined,
): ThreadTellDeliveryMode {
  if (value === undefined) {
    return senderThreadId === undefined ? "steer" : "steer-if-supported";
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "steer") return "steer";
  if (normalized === "steer-if-active") return "steer";
  if (normalized === "queue") return "queue";
  if (normalized === "queue-if-active") return "queue";
  if (normalized === "auto") return "auto";
  if (normalized === "steer-if-supported") return "steer-if-supported";
  throw new Error(
    `Invalid message mode '${value}'. Expected 'queue', 'steer', 'steer-if-supported', or 'auto'.`,
  );
}
