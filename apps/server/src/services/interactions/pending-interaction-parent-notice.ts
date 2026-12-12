import {
  buildPendingInteractionApprovalResolution,
  formatPendingInteractionSubjectDetailLines,
} from "@bb/core-ui";
import {
  isApprovalPendingInteraction,
  isPluginExtensionPendingInteraction,
  isPluginPendingInteraction,
  isUserQuestionPendingInteraction,
  parseExtensionKind,
  type ApprovalPendingInteraction,
  type PendingInteraction,
  type PendingInteractionUserQuestionQuestion,
  type Thread,
  type UserQuestionPendingInteraction,
} from "@bb/domain";
import { sliceUtf16Head } from "@bb/text-utils";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { deferAfterResponse } from "../lib/response-deferral.js";
import {
  queueChildThreadNeedsAttentionNotificationBestEffort,
  type ChildThreadBlockerNotice,
} from "../threads/child-thread-notifications.js";
import { isParentNotifiableChildThread } from "../threads/thread-parent.js";

const APPROVAL_DETAIL_MAX_LINES = 4;
const APPROVAL_DETAIL_MAX_CHARS = 700;
const QUESTION_PROMPT_MAX_CHARS = 300;
const OPTION_LABEL_MAX_CHARS = 80;
const TITLE_MAX_CHARS = 200;
const TRUNCATION_MARKER = "\n[... summary truncated ...]";
const SHELL_SAFE_WORD = /^[A-Za-z0-9_\-.:/@%+,]+$/u;

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim().replace(/\s+/gu, " ");
  return trimmed.length <= maxChars
    ? trimmed
    : `${sliceUtf16Head(trimmed, maxChars - 1).trimEnd()}…`;
}

function shellWord(value: string): string {
  return SHELL_SAFE_WORD.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

function interactionTarget(interaction: PendingInteraction): string {
  return `${interaction.id} ${interaction.threadId}`;
}

function sdkTarget(interaction: PendingInteraction): string {
  return `threadId: ${JSON.stringify(interaction.threadId)}, interactionId: ${JSON.stringify(interaction.id)}`;
}

function showCommand(interaction: PendingInteraction): string {
  return `bb thread interactions show ${interactionTarget(interaction)}`;
}

function questionSelectionRule(
  question: PendingInteractionUserQuestionQuestion,
): string {
  const optionCount = question.options?.length ?? 0;
  const parts: string[] = [];
  if (optionCount > 0) {
    parts.push(
      question.multiSelect
        ? "Select one or more options (repeat --choice)."
        : "Select one option.",
    );
  }
  parts.push(
    question.allowFreeText
      ? `Free text allowed (\`--text ${shellWord(question.id)}=<text>\`).`
      : "Free text not allowed.",
  );
  if (!question.required) parts.push("Optional.");
  return parts.join(" ");
}

function questionLines(
  question: PendingInteractionUserQuestionQuestion,
  index: number,
): string[] {
  const options = question.options ?? [];
  return [
    `${index + 1}. ${truncateText(question.prompt, QUESTION_PROMPT_MAX_CHARS)}`,
    `   Question id: ${shellWord(question.id)}`,
    ...(options.length > 0
      ? [
          "   Option values (labels in parentheses):",
          ...options.map(
            (option) =>
              `   - ${shellWord(option.value)} (${truncateText(option.label, OPTION_LABEL_MAX_CHARS)})`,
          ),
        ]
      : []),
    `   ${questionSelectionRule(question)}`,
  ];
}

function questionAnswerFlag(
  question: PendingInteractionUserQuestionQuestion,
): string {
  return (question.options?.length ?? 0) > 0
    ? `--choice ${shellWord(question.id)}=<option value>`
    : `--text ${shellWord(question.id)}=<text>`;
}

function questionSdkAnswer(
  question: PendingInteractionUserQuestionQuestion,
): string {
  const hasOptions = (question.options?.length ?? 0) > 0;
  const selected = hasOptions ? `["<option value>"]` : "[]";
  const freeText = question.allowFreeText
    ? hasOptions
      ? `, freeText: "<optional text>"`
      : `, freeText: "<text>"`
    : "";
  return `${JSON.stringify(question.id)}: { selected: ${selected}${freeText} }`;
}

function buildUserQuestionNotice(
  interaction: UserQuestionPendingInteraction,
): ChildThreadBlockerNotice {
  const { questions } = interaction.payload;
  const answers = questions.map(questionSdkAnswer).join(", ");
  return {
    blockerSummary: [
      `Blocked on a user question (interaction ${interaction.id}):`,
      ...questions.flatMap(questionLines),
    ].join("\n"),
    answerCommand: [
      `bb thread interactions answer ${interactionTarget(interaction)}`,
      ...questions.map(questionAnswerFlag),
    ].join(" "),
    answerSdkCall: `threads.interactions.resolve({ ${sdkTarget(interaction)}, resolution: { kind: "user_answer", answers: { ${answers} } } })`,
  };
}

function approvalLabel(interaction: ApprovalPendingInteraction): string {
  switch (interaction.payload.subject.kind) {
    case "command":
      return "a command approval";
    case "file_change":
      return "a file-change approval";
    case "permission_grant":
      return "a permission grant";
    case "plan":
      return "a plan review";
    case "tool_use":
      return "a tool-use approval";
    default: {
      const exhaustiveCheck: never = interaction.payload.subject;
      return exhaustiveCheck;
    }
  }
}

function approvalDetails(interaction: ApprovalPendingInteraction): string[] {
  const lines = formatPendingInteractionSubjectDetailLines(interaction)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, APPROVAL_DETAIL_MAX_LINES);
  const details = lines.join("\n");
  if (details.length <= APPROVAL_DETAIL_MAX_CHARS) return lines;
  const retained = sliceUtf16Head(
    details,
    APPROVAL_DETAIL_MAX_CHARS - TRUNCATION_MARKER.length,
  ).trimEnd();
  return [`${retained}${TRUNCATION_MARKER}`];
}

function buildApprovalNotice(
  interaction: ApprovalPendingInteraction,
): ChildThreadBlockerNotice {
  const { availableDecisions, subject } = interaction.payload;
  const approveDecision = availableDecisions.includes("allow_once")
    ? "allow_once"
    : "allow_for_session";
  const target = interactionTarget(interaction);
  const resolve = (decision: "allow_once" | "allow_for_session" | "deny") =>
    `threads.interactions.resolve({ ${sdkTarget(interaction)}, resolution: ${JSON.stringify(
      buildPendingInteractionApprovalResolution(interaction, decision),
    )} })`;
  return {
    blockerSummary: [
      `Blocked on ${approvalLabel(interaction)} (interaction ${interaction.id}):`,
      ...approvalDetails(interaction),
    ].join("\n"),
    approveCommand:
      subject.kind === "permission_grant"
        ? `bb thread interactions grant ${target} --scope turn`
        : `bb thread interactions approve ${target}`,
    denyCommand: `bb thread interactions deny ${target}`,
    approveSdkCall: resolve(approveDecision),
    denySdkCall: resolve("deny"),
  };
}

export function buildChildThreadBlockerNotice(
  interaction: PendingInteraction,
): ChildThreadBlockerNotice {
  if (isUserQuestionPendingInteraction(interaction)) {
    return buildUserQuestionNotice(interaction);
  }
  if (isApprovalPendingInteraction(interaction)) {
    return buildApprovalNotice(interaction);
  }
  const respondCommand = `bb thread interactions respond ${interactionTarget(interaction)} --value '<json>'`;
  const respondSdkCall = `threads.interactions.respond({ ${sdkTarget(interaction)}, value: <json> })`;
  const title = truncateText(interaction.payload.title, TITLE_MAX_CHARS);
  if (isPluginExtensionPendingInteraction(interaction)) {
    const { pluginId } = parseExtensionKind(interaction.payload.kind);
    return {
      blockerSummary: `Blocked on a ${pluginId} request (interaction ${interaction.id}): ${title}`,
      requestRespondCommand: respondCommand,
      respondSdkCall,
      showCommand: showCommand(interaction),
    };
  }
  if (!isPluginPendingInteraction(interaction)) {
    const exhaustiveCheck: never = interaction;
    return exhaustiveCheck;
  }
  const formSummary = `Waiting on a ${interaction.origin.pluginId} form (interaction ${interaction.id}): ${title}`;
  return interaction.turnId === null
    ? {
        blockerSummary: formSummary,
        pluginRespondCommand: respondCommand,
        respondSdkCall,
        showCommand: showCommand(interaction),
      }
    : {
        blockerSummary: formSummary,
        requestRespondCommand: respondCommand,
        respondSdkCall,
        showCommand: showCommand(interaction),
      };
}

export function requestPendingInteractionParentNotice(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
  interaction: PendingInteraction,
): void {
  if (!isParentNotifiableChildThread(thread, "needs-attention")) {
    return;
  }
  const parentThreadId = thread.parentThreadId;
  deferAfterResponse({
    config: deps.config,
    context: {
      childThreadId: thread.id,
      interactionId: interaction.id,
      parentThreadId,
    },
    logger: deps.logger,
    name: "Child thread needs-attention notification",
    work: () =>
      queueChildThreadNeedsAttentionNotificationBestEffort(deps, {
        blockerNotice: buildChildThreadBlockerNotice(interaction),
        childThread: thread,
        parentThreadId,
      }),
  });
}
