import { createHash } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { testSeam, type EchoReply } from "./harness.js";
import { SUMMARY_ASK } from "./idle-compaction.js";

export const ECHO_PROVIDER = "echo";
export const ECHO_MODEL_ID = "echo-1";
export const ECHO_TEXT_MODEL_ID = "echo-text";
export const ECHO_CONTEXT_WINDOW = 128_000;
const ECHO_TOKENS_PER_SECOND = 60;
const QUEUED_RESPONSES = 16;
const OWN_SUMMARIZER_ASK = "Create a structured context checkpoint summary";

export const ECHO_SUMMARY = [
  "## Goal",
  "Carry on from where the conversation was summarized.",
  "",
  "## Constraints & Preferences",
  "- (none)",
  "",
  "## Critical Context",
  "- (none)",
].join("\n");

interface ScriptMessage {
  role: string;
  content: unknown;
}

interface ScriptContext {
  messages: readonly ScriptMessage[];
}

interface ToolLine {
  name: string;
  arguments: Record<string, never>;
}

function messageText(content: unknown, between = ""): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((block: { type?: unknown }) => block.type === "text")
    .map((block: { text?: unknown }) =>
      typeof block.text === "string" ? block.text : "",
    )
    .join(between);
}

function blockOf(block: {
  type?: unknown;
  text?: unknown;
  data?: unknown;
  mimeType?: unknown;
}) {
  if (block.type === "image" && typeof block.data === "string") {
    const bytes = Buffer.from(block.data, "base64");
    return {
      type: "image",
      mimeType: block.mimeType,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  return { type: block.type, text: block.text };
}

function contentOf(context: ScriptContext): string {
  const users = context.messages
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : Array.isArray(message.content)
          ? message.content.map(blockOf)
          : [],
    );
  return `content: ${JSON.stringify(users)}`;
}

function picturesOf(context: ScriptContext): string {
  const pictures = context.messages.flatMap((message) =>
    Array.isArray(message.content)
      ? message.content
          .map(blockOf)
          .filter((block) => block.type === "image")
          .map((block) => ({ role: message.role, ...block }))
      : [],
  );
  return `pictures: ${JSON.stringify(pictures)}`;
}

function toolLines(text: string): ToolLine[] {
  const lines: ToolLine[] = [];
  for (const line of text.split("\n")) {
    const match = /^\/tool\s+([\w-]+)\s+(\{.*\})\s*$/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      continue;
    }
    lines.push({ name: match[1], arguments: JSON.parse(match[2]) });
  }
  return lines;
}

function echoAnswer(context: ScriptContext): AssistantMessage {
  const conversation = context.messages.filter(
    (message) => message.role !== "system",
  );
  const lastUserIndex = conversation.findLastIndex(
    (message) => message.role === "user",
  );
  const said = messageText(conversation[lastUserIndex]?.content, "\n")
    .replace(
      /^(?:<environment-update>\n[\s\S]*?<\/environment-update>\s*)?<turn-context>\n[\s\S]*?<\/turn-context>\s*/u,
      "",
    )
    .trim();
  const results = conversation
    .slice(lastUserIndex + 1)
    .filter((message) => message.role === "toolResult");

  if (said.includes(SUMMARY_ASK) || said.includes(OWN_SUMMARIZER_ASK)) {
    return fauxAssistantMessage(ECHO_SUMMARY);
  }
  const tools = toolLines(said);
  const nextTool = tools[results.length];
  if (nextTool !== undefined) {
    const quiet = /^\/quiet\s*$/mu.test(said);
    return fauxAssistantMessage(
      [
        ...(quiet ? [] : [fauxText(`Calling ${nextTool.name}.`)]),
        fauxToolCall(nextTool.name, nextTool.arguments),
      ],
      { stopReason: "toolUse" },
    );
  }
  const titled = /^You create concise titles[\s\S]*?\nTask:\n(.+)/u.exec(said);
  if (titled?.[1] !== undefined) {
    const later = /\nLater messages from the user[^\n]*\n- (.+)/u.exec(said);
    return fauxAssistantMessage(
      `Echo title: ${(later?.[1] ?? titled[1]).trim()}`,
    );
  }
  if (/^\/content\b/mu.test(said)) {
    return fauxAssistantMessage(contentOf(context));
  }
  if (/^\/pictures\b/mu.test(said)) {
    return fauxAssistantMessage(
      `${picturesOf(context)}\n\nThe tool returned:\n\n${messageText(results.at(-1)?.content)}`,
    );
  }
  if (tools.length > 0) {
    return fauxAssistantMessage(
      `The tool returned:\n\n${messageText(results.at(-1)?.content)}`,
    );
  }

  const failure = /^\/fail\s+([\s\S]+)$/u.exec(said);
  if (failure?.[1] !== undefined) {
    return fauxAssistantMessage([], {
      stopReason: "error",
      errorMessage: failure[1].trim(),
    });
  }
  const long = /^\/long\s+(\d+)\s*$/u.exec(said);
  if (long?.[1] !== undefined) {
    const words = Array.from(
      { length: Number(long[1]) },
      (_, index) => `word${index + 1}`,
    );
    const lines: string[] = [];
    for (let at = 0; at < words.length; at += 10) {
      lines.push(words.slice(at, at + 10).join(" "));
    }
    return fauxAssistantMessage(`${lines.join("\n")}\nend of the long reply`);
  }
  const think = /^\/think\s+([\s\S]+)$/u.exec(said);
  if (think?.[1] !== undefined) {
    return fauxAssistantMessage([
      fauxThinking(`Thinking about: ${think[1].trim()}`),
      fauxText(`echo: ${think[1].trim()}`),
    ]);
  }
  return fauxAssistantMessage(`echo: ${said}`);
}

function scripted(reply: EchoReply): AssistantMessage {
  if (reply.error !== undefined) {
    return fauxAssistantMessage([], {
      stopReason: "error",
      errorMessage: reply.error,
    });
  }
  if (reply.toolCall !== undefined) {
    return fauxAssistantMessage(
      [fauxToolCall(reply.toolCall.name, reply.toolCall.arguments as never)],
      { stopReason: "toolUse" },
    );
  }
  return fauxAssistantMessage(reply.text ?? "");
}

export interface EchoModels {
  models: Models;
}

export function createEchoModels(): EchoModels {
  const seam = testSeam().echo;
  const contextWindow = seam?.contextWindow ?? ECHO_CONTEXT_WINDOW;
  const faux = fauxProvider({
    provider: ECHO_PROVIDER,
    tokensPerSecond: seam?.tokensPerSecond ?? ECHO_TOKENS_PER_SECOND,
    models: [
      {
        id: ECHO_MODEL_ID,
        name: "Echo",
        reasoning: true,
        contextWindow,
      },
      {
        id: ECHO_TEXT_MODEL_ID,
        name: "Echo (text only)",
        reasoning: true,
        contextWindow,
        input: ["text"],
      },
    ],
  });
  if (seam?.longCacheSeconds !== undefined) {
    for (const model of faux.models) {
      model.promptCache = { long: seam.longCacheSeconds };
    }
  }
  const answer = (
    context: ScriptContext,
    options?: { cacheRetention?: string; sessionId?: string },
    _state?: unknown,
    model?: { id: string },
  ): AssistantMessage => {
    if (faux.getPendingResponseCount() < QUEUED_RESPONSES) {
      faux.appendResponses(
        Array.from({ length: QUEUED_RESPONSES }, () => answer),
      );
    }
    const reply = testSeam().echo?.answer?.({
      model: model?.id ?? ECHO_MODEL_ID,
      messages: context.messages,
      options:
        options === undefined
          ? undefined
          : {
              ...(options.cacheRetention === undefined
                ? {}
                : { cacheRetention: options.cacheRetention }),
              ...(options.sessionId === undefined
                ? {}
                : { sessionId: options.sessionId }),
            },
    });
    return reply === undefined ? echoAnswer(context) : scripted(reply);
  };
  faux.setResponses(Array.from({ length: QUEUED_RESPONSES }, () => answer));
  const models = createModels();
  models.setProvider(faux.provider);
  return { models };
}
