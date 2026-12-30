import { printPromptHistory } from "../prompt-history.js";
import { printRow, timestamp } from "../../inspect-output.js";
import { outputJson } from "../../command-result.js";
import { Command } from "commander";
import { updateThreadTabsRequestSchema } from "@bb/server-contract";
import {
  RESTART_RESUME_RETRY_REASON,
  queuedMessageWaitHolderSchema,
  type PromptInput,
  type QueuedMessageWaitHolder,
} from "@bb/domain";
import type { ThreadQueuedMessagesResult } from "@bb/sdk";
import {
  columnWidths,
  printBorderlessTable,
  truncateCell,
} from "../../table.js";
import { describeQueueWait } from "./actions.js";
import { resolveSenderThreadId } from "../../context-env.js";
import { formatQueueSendCountdown, parseSendAt } from "./send-time.js";
import { action } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import {
  requireTextInput,
  resolveTextInput,
  TEXT_FILE_HELP_SUFFIX,
} from "../../text-input.js";
import {
  confirmDestructiveAction,
  parseReasoningLevel,
  requireThreadIdOrSelf,
} from "../helpers.js";
import {
  addPromptAttachmentOptions,
  preparePromptInputs,
  type PromptAttachmentOptions,
  parsePermissionMode,
  parseServiceTier,
  PERMISSION_MODE_HELP,
  SERVICE_TIER_HELP,
} from "./helpers.js";

interface JsonOptions {
  json?: boolean;
}

interface SelfOptions extends JsonOptions {
  self?: boolean;
}

interface SectionDeleteOptions extends JsonOptions {
  yes?: boolean;
}

interface SearchOptions extends JsonOptions {
  limit?: string;
}

interface HistoryOptions extends JsonOptions {
  limit?: string;
}

interface QueueListOptions extends JsonOptions {
  waitHolder?: string;
}

interface QueueCreateOptions extends JsonOptions, PromptAttachmentOptions {
  messageFile?: string;
  model?: string;
}

interface QueueUpdateOptions extends JsonOptions, PromptAttachmentOptions {
  clearSendAt?: boolean;
  messageFile?: string;
  model?: string;
  permissionMode?: string;
  reasoningLevel?: string;
  sendAt?: string;
  serviceTier?: string;
}

interface QueueSendOptions extends JsonOptions {
  mode?: "auto" | "steer";
}

interface QueueReorderOptions extends JsonOptions {
  after?: string;
  before?: string;
  groupBoundary?: string;
}

interface QueueGroupOptions extends JsonOptions {
  prefix: string;
}

interface ReorderPinnedOptions extends JsonOptions {
  after?: string;
  before?: string;
}

const THREAD_SEARCH_LIMIT_PER_GROUP_MAX = 50;

function parsePositiveInteger(
  value: string | undefined,
  flag: string,
  maximum?: number,
): string | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/u.test(value) || Number(value) < 1) {
    throw new Error(`${flag} must be a positive integer.`);
  }
  if (maximum !== undefined && Number(value) > maximum) {
    throw new Error(`${flag} must be at most ${maximum}.`);
  }
  return value;
}

const MAX_QUEUE_TEXT_WIDTH = 40;

function printQueueTable(rows: ThreadQueuedMessagesResult): void {
  const now = Date.now();
  const table = rows.map((row) => [
    row.id,
    row.threadId,
    row.initiator === "user"
      ? ""
      : row.initiator === "system"
        ? "System"
        : (row.senderThreadId ?? "Agent"),
    truncateCell(
      row.payload.kind === "retry" &&
        row.payload.reason === RESTART_RESUME_RETRY_REASON
        ? `Resume after ${RESTART_RESUME_RETRY_REASON}`
        : queuedMessagePreview(row.content),
      MAX_QUEUE_TEXT_WIDTH,
    ),
    row.state,
    truncateCell(
      row.failureReason === null
        ? describeQueueWait(row)
        : `Failed: ${row.failureReason}`,
      MAX_QUEUE_TEXT_WIDTH,
    ),
    formatQueueSendCountdown(row.sendAt, now),
  ]);
  printBorderlessTable(
    {
      head: [
        "ID",
        "Thread",
        "Sender",
        "Message",
        "State",
        "Waiting on",
        "Send at",
      ],
      colWidths: columnWidths(table, [2, 6, 6, 7, 5, 10, 7]),
    },
    table,
  );
  for (const row of rows) {
    if (row.failureReason === null) continue;
    console.log(`Failed ${row.id}: ${row.failureReason}`);
    console.log(`Retry: bb thread queue send ${row.threadId} ${row.id}`);
  }
}

function queuedMessagePreview(content: PromptInput[]): string {
  const text = content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join(" ");
  return text.trim() === "" ? "(no text)" : text;
}

function parseWaitHolder(value: string): QueuedMessageWaitHolder {
  const parsed = queuedMessageWaitHolderSchema.safeParse(value.trim());
  if (parsed.success) return parsed.data;
  throw new Error(
    `Invalid --wait-holder value '${value}'. Expected 'plugin:<plugin-id>'.`,
  );
}

export function registerOrganizationCommands(
  parent: Command,
  getUrl: () => string,
): void {
  const section = parent
    .command("section")
    .description("Manage thread sections");

  section
    .command("list")
    .description("List thread sections")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: JsonOptions) => {
        const sections = await createCliBbSdk(getUrl()).threadSections.list();
        if (outputJson(opts, sections)) return;
        if (sections.length === 0) {
          console.log("No thread sections found");
          return;
        }
        for (const item of sections) console.log(`${item.id}\t${item.name}`);
      }),
    );

  section
    .command("create <name>")
    .description("Create a thread section")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (name: string, opts: JsonOptions) => {
        const result = await createCliBbSdk(getUrl()).threadSections.create({
          name,
        });
        if (outputJson(opts, result)) return;
        console.log(`Thread section ${result.id} created: ${result.name}`);
      }),
    );

  section
    .command("rename <id> <name>")
    .description("Rename a thread section")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, name: string, opts: JsonOptions) => {
        const result = await createCliBbSdk(getUrl()).threadSections.update({
          id,
          name,
        });
        if (outputJson(opts, result)) return;
        console.log(`Thread section ${result.id} renamed: ${result.name}`);
      }),
    );

  section
    .command("delete <id>")
    .description("Delete a thread section and remove its thread assignments")
    .option("--yes", "Skip the confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: SectionDeleteOptions) => {
        if (
          !opts.yes &&
          !(await confirmDestructiveAction(`Delete thread section ${id}?`))
        )
          return;
        const result = await createCliBbSdk(getUrl()).threadSections.delete({
          id,
        });
        if (outputJson(opts, result)) return;
        console.log(
          `Thread section ${result.id} deleted; ${result.updatedThreadCount} thread(s) unsectioned`,
        );
      }),
    );

  parent
    .command("search <query>")
    .description("Search threads and messages")
    .option(
      "--limit <count>",
      `Maximum results per group (1-${THREAD_SEARCH_LIMIT_PER_GROUP_MAX})`,
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (query: string, opts: SearchOptions) => {
        const result = await createCliBbSdk(getUrl()).threads.search({
          query,
          limitPerGroup: parsePositiveInteger(
            opts.limit,
            "--limit",
            THREAD_SEARCH_LIMIT_PER_GROUP_MAX,
          ),
        });
        if (outputJson(opts, result)) return;
        for (const [label, group] of [
          ["Active", result.active],
          ["Archived", result.archived],
        ] as const) {
          if (!group.total) continue;
          console.log(
            `${label}: ${group.results.length} of ${group.total}${group.totalCapped ? "+" : ""}`,
          );
          for (const { thread, matches } of group.results) {
            printRow(
              thread.id,
              timestamp(thread.updatedAt),
              thread.title?.trim() || thread.titleFallback?.trim() || "-",
            );
            for (const match of matches) {
              printRow(
                "  " + match.sourceKind,
                match.sourceSeq === null ? null : "#" + match.sourceSeq,
                match.text.replace(/\s+/gu, " "),
              );
            }
          }
        }
        if (!result.active.total && !result.archived.total)
          console.log("No threads found");
      }),
    );

  parent
    .command("history <id>")
    .description("List a thread's prompt history")
    .option("--limit <count>", "Maximum history entries")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: HistoryOptions) => {
        const result = await createCliBbSdk(getUrl()).threads.promptHistory({
          threadId: id,
          limit: parsePositiveInteger(opts.limit, "--limit"),
        });
        if (outputJson(opts, result)) return;
        printPromptHistory(result);
      }),
    );

  for (const [name, markRead] of [
    ["read", true],
    ["unread", false],
  ] as const) {
    parent
      .command(`${name} [id]`)
      .description(`Mark a thread ${name}`)
      .option("--self", "Target the current thread (from BB_THREAD_ID)")
      .option("--json", "Print machine-readable JSON output")
      .action(
        action(async (id: string | undefined, opts: SelfOptions) => {
          const threadId = requireThreadIdOrSelf(id, opts);
          const sdk = createCliBbSdk(getUrl());
          const result = markRead
            ? await sdk.threads.markRead({ threadId })
            : await sdk.threads.markUnread({ threadId });
          if (outputJson(opts, result)) return;
          console.log(`Thread ${threadId} marked ${name}`);
        }),
      );
  }

  parent
    .command("reorder-pinned <id>")
    .description("Move a pinned thread between adjacent pinned threads")
    .option("--after <id>", "Previous pinned thread, or omit for the start")
    .option("--before <id>", "Next pinned thread, or omit for the end")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ReorderPinnedOptions) => {
        const result = await createCliBbSdk(getUrl()).threads.reorderPinned({
          threadId: id,
          previousThreadId: opts.after ?? null,
          nextThreadId: opts.before ?? null,
        });
        if (outputJson(opts, result)) return;
        console.log(`Pinned thread ${id} reordered`);
      }),
    );

  const queue = parent
    .command("queue")
    .description("Manage queued thread messages");
  queue
    .command("list [threadId]")
    .description("List queued messages; omit the thread to list every one")
    .option(
      "--wait-holder <holder>",
      "Filter to rows one plugin is holding: plugin:<plugin-id>",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (threadId: string | undefined, opts: QueueListOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const result =
          threadId === undefined
            ? await sdk.threads.queue.list({
                ...(opts.waitHolder
                  ? { waitHolder: parseWaitHolder(opts.waitHolder) }
                  : {}),
              })
            : await sdk.threads.queuedMessages.list({ threadId });
        if (outputJson(opts, result)) return;
        if (result.length === 0) {
          console.log("No queued messages found");
          return;
        }
        printQueueTable(result);
      }),
    );
  const createMessage = queue
    .command("create <threadId> [message]")
    .description("Create a queued message with text and attachments")
    .option("--model <model>", "Model override for the queued message")
    .option(
      "--message-file <path>",
      `Read the message from a file instead of [message]; ${TEXT_FILE_HELP_SUFFIX}`,
    );
  addPromptAttachmentOptions(createMessage)
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          threadId: string,
          inlineMessage: string | undefined,
          opts: QueueCreateOptions,
        ) => {
          const message = await requireTextInput({
            file: opts.messageFile,
            fileLabel: "--message-file",
            inline: inlineMessage,
            inlineLabel: "<message>",
          });
          const sdk = createCliBbSdk(getUrl());
          const input = await preparePromptInputs({
            sdk,
            target: { threadId },
            message,
            attachments: opts,
          });
          const senderThreadId = resolveSenderThreadId(threadId);
          const result = await sdk.threads.queuedMessages.create({
            threadId,
            input,
            ...(opts.model ? { model: opts.model } : {}),
            ...(senderThreadId !== undefined ? { senderThreadId } : {}),
          });
          if (outputJson(opts, result)) return;
          console.log(
            `Queued message ${result.id} created for thread ${threadId}`,
          );
        },
      ),
    );
  const updateMessage = queue
    .command("update <threadId> <messageId> [message]")
    .description(
      "Update a queued message's text, send time, or execution options in place",
    )
    .option(
      "--message-file <path>",
      `Read the message from a file instead of [message]; ${TEXT_FILE_HELP_SUFFIX}`,
    );
  addPromptAttachmentOptions(updateMessage)
    .option(
      "--send-at <when>",
      "Change when it sends: an ISO 8601 timestamp (2026-08-25T09:00) or a duration from now (30s, 10m, 2h, 7d); the message text is optional",
    )
    .option(
      "--clear-send-at",
      "Remove its send time so it goes once nothing else holds it; the message text is optional",
    )
    .option(
      "--model <model>",
      "Model ID to send it with; the message text is optional",
    )
    .option(
      "--reasoning-level <level>",
      "Reasoning level id the model lists: low, medium, high, xhigh, max, or a provider-specific id",
    )
    .option("--permission-mode <mode>", PERMISSION_MODE_HELP)
    .option("--service-tier <tier>", SERVICE_TIER_HELP)
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          threadId: string,
          messageId: string,
          inlineMessage: string | undefined,
          opts: QueueUpdateOptions,
        ) => {
          if (opts.sendAt !== undefined && opts.clearSendAt === true) {
            throw new Error(
              "Provide only one of --send-at or --clear-send-at.",
            );
          }
          const sendAt =
            opts.sendAt !== undefined
              ? parseSendAt(opts.sendAt)
              : opts.clearSendAt === true
                ? null
                : undefined;
          const execution = {
            model: opts.model,
            permissionMode: parsePermissionMode(opts.permissionMode),
            reasoningLevel: parseReasoningLevel(opts.reasoningLevel),
            serviceTier: parseServiceTier(opts.serviceTier),
          };
          const changesExecution = Object.values(execution).some(
            (value) => value !== undefined,
          );
          const textInput = {
            file: opts.messageFile,
            fileLabel: "--message-file",
            inline: inlineMessage,
            inlineLabel: "<message>",
          };
          const attachesFiles = opts.file.length > 0 || opts.image.length > 0;
          const message =
            (sendAt === undefined && !changesExecution) || attachesFiles
              ? await requireTextInput(textInput)
              : await resolveTextInput(textInput);
          const sdk = createCliBbSdk(getUrl());
          const queuedMessages = sdk.threads.queuedMessages;
          const existing = (await queuedMessages.list({ threadId })).find(
            (queuedMessage) => queuedMessage.id === messageId,
          );
          if (!existing) {
            throw new Error(
              `Queued message ${messageId} not found on thread ${threadId}.`,
            );
          }
          const input =
            message === undefined
              ? undefined
              : await preparePromptInputs({
                  sdk,
                  target: { threadId },
                  message,
                  attachments: opts,
                });
          const result = await queuedMessages.update({
            threadId,
            queuedMessageId: messageId,
            expectedUpdatedAt: existing.updatedAt,
            ...(input === undefined ? {} : { input }),
            ...(sendAt === undefined ? {} : { sendAt }),
            ...(execution.model === undefined
              ? {}
              : { model: execution.model }),
            ...(execution.permissionMode === undefined
              ? {}
              : { permissionMode: execution.permissionMode }),
            ...(execution.reasoningLevel === undefined
              ? {}
              : { reasoningLevel: execution.reasoningLevel }),
            ...(execution.serviceTier === undefined
              ? {}
              : { serviceTier: execution.serviceTier }),
          });
          if (outputJson(opts, result)) return;
          console.log(
            sendAt === undefined
              ? `Queued message ${messageId} updated`
              : result.sendAt === null
                ? `Queued message ${messageId} updated; it has no send time`
                : `Queued message ${messageId} updated; sends at ${new Date(result.sendAt).toLocaleString()}`,
          );
        },
      ),
    );
  queue
    .command("send <threadId> <messageId>")
    .description("Send and remove a queued message")
    .option("--mode <mode>", "Delivery mode: auto or steer", "auto")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (threadId: string, messageId: string, opts: QueueSendOptions) => {
          if (opts.mode !== "auto" && opts.mode !== "steer")
            throw new Error("--mode must be auto or steer.");
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.queuedMessages.send({
            threadId,
            queuedMessageId: messageId,
            mode: opts.mode,
          });
          if (outputJson(opts, result)) return;
          if (result.delivery === "queued") {
            console.log(
              `Queued message ${messageId} is still queued (${describeQueueWait(result.queuedMessage)})`,
            );
            return;
          }
          console.log(`Queued message ${messageId} sent`);
        },
      ),
    );
  queue
    .command("delete <threadId> <messageId>")
    .description("Delete a queued message")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (threadId: string, messageId: string, opts: JsonOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).threads.queuedMessages.delete({
          threadId,
          queuedMessageId: messageId,
        });
        if (outputJson(opts, result)) return;
        console.log(`Queued message ${messageId} deleted`);
      }),
    );
  queue
    .command("reorder <threadId> <messageId>")
    .description("Move a queued message between adjacent messages")
    .option("--after <id>", "Previous queued message, or omit for the start")
    .option("--before <id>", "Next queued message, or omit for the end")
    .option("--group-boundary <id>", "Current group-boundary message id")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          threadId: string,
          messageId: string,
          opts: QueueReorderOptions,
        ) => {
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.queuedMessages.reorder({
            threadId,
            queuedMessageId: messageId,
            previousQueuedMessageId: opts.after ?? null,
            nextQueuedMessageId: opts.before ?? null,
            ...(opts.groupBoundary
              ? { groupBoundaryQueuedMessageId: opts.groupBoundary }
              : {}),
          });
          if (outputJson(opts, result)) return;
          console.log(`Queued message ${messageId} reordered`);
        },
      ),
    );
  queue
    .command("group <threadId> <boundaryMessageId>")
    .description("Set the grouped queued-message prefix")
    .requiredOption(
      "--prefix <ids>",
      "Comma-separated expected grouped-prefix ids",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          threadId: string,
          boundaryMessageId: string,
          opts: QueueGroupOptions,
        ) => {
          const prefix = opts.prefix
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean);
          if (prefix.length === 0)
            throw new Error("--prefix must contain at least one message id.");
          const result = await createCliBbSdk(
            getUrl(),
          ).threads.queuedMessages.setGroupBoundary({
            threadId,
            groupBoundaryQueuedMessageId: boundaryMessageId,
            expectedGroupedPrefixQueuedMessageIds: prefix,
          });
          if (outputJson(opts, result)) return;
          console.log(
            `Queued message group boundary set to ${boundaryMessageId}`,
          );
        },
      ),
    );

  const tabs = parent
    .command("tabs")
    .description("Inspect and update persisted thread panel tabs");
  tabs
    .command("show <threadId>")
    .description("Show persisted panel tabs")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (threadId: string, opts: JsonOptions) => {
        const result = await createCliBbSdk(getUrl()).threads.tabs.get({
          threadId,
        });
        if (outputJson(opts, result)) return;
        console.log(`Revision: ${result.revision}`);
        if (!result.tabs.length) console.log("No tabs found");
        for (const tab of result.tabs) {
          let detail: string | undefined;
          if ("path" in tab) detail = tab.path;
          else if (tab.kind === "terminal") detail = tab.terminalId;
          else if (tab.kind === "browser") detail = tab.title || tab.url;
          else if (tab.kind === "plugin-fixed")
            detail = tab.pluginId + "/" + tab.tabId;
          else if ("title" in tab) detail = tab.title;
          printRow(tab.id, tab.kind, detail);
        }
      }),
    );
  tabs
    .command("set <threadId>")
    .description("Replace persisted panel tabs with revision checking")
    .requiredOption("--expected-revision <number>", "Current tab revision")
    .requiredOption("--tabs-json <json>", "JSON array of tab descriptors")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          threadId: string,
          opts: JsonOptions & {
            expectedRevision: string;
            tabsJson: string;
          },
        ) => {
          const request = updateThreadTabsRequestSchema.parse({
            expectedRevision: Number(opts.expectedRevision),
            tabs: JSON.parse(opts.tabsJson),
          });
          const result = await createCliBbSdk(getUrl()).threads.tabs.update({
            threadId,
            ...request,
          });
          if (outputJson(opts, result)) return;
          console.log(
            `Thread ${threadId} tabs updated to revision ${result.revision}`,
          );
        },
      ),
    );
}
