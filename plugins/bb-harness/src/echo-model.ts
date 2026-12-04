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

export const ECHO_PROVIDER = "echo";
export const ECHO_MODEL_ID = "echo-1";
export const ECHO_TEXT_MODEL_ID = "echo-text";
export const ECHO_CONTEXT_WINDOW = 128_000;
const ECHO_TOKENS_PER_SECOND = 60;
const QUEUED_RESPONSES = 16;

interface ScriptMessage {
  role: string;
  content: unknown;
  sections?: Record<string, string | null>;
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

function instructionsOf(context: ScriptContext): string {
  return context.messages
    .filter((message) => message.role === "system")
    .flatMap((message) => [
      messageText(message.content, "\n"),
      ...Object.values(message.sections ?? {}).filter(
        (section) => section !== null,
      ),
    ])
    .join("\n");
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
  const said = messageText(conversation[lastUserIndex]?.content, "\n").trim();
  const results = conversation
    .slice(lastUserIndex + 1)
    .filter((message) => message.role === "toolResult");

  const tools = toolLines(said);
  const nextTool = tools[results.length];
  if (nextTool !== undefined) {
    return fauxAssistantMessage(
      [
        fauxText(`Calling ${nextTool.name}.`),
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
  const about = /^\/instructions\s+(.+)$/mu.exec(said);
  if (about?.[1] !== undefined) {
    const wanted = about[1].trim();
    const part = instructionsOf(context)
      .split("\n\n")
      .find((paragraph) => paragraph.includes(wanted));
    return fauxAssistantMessage(`instructions: ${part ?? "(nothing)"}`);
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

export interface EchoModels {
  models: Models;
}

export function createEchoModels(): EchoModels {
  const faux = fauxProvider({
    provider: ECHO_PROVIDER,
    tokensPerSecond: ECHO_TOKENS_PER_SECOND,
    models: [
      {
        id: ECHO_MODEL_ID,
        name: "Echo",
        reasoning: true,
        contextWindow: ECHO_CONTEXT_WINDOW,
      },
      {
        id: ECHO_TEXT_MODEL_ID,
        name: "Echo (text only)",
        reasoning: true,
        contextWindow: ECHO_CONTEXT_WINDOW,
        input: ["text"],
      },
    ],
  });
  const answer = (context: ScriptContext): AssistantMessage => {
    if (faux.getPendingResponseCount() < QUEUED_RESPONSES) {
      faux.appendResponses(
        Array.from({ length: QUEUED_RESPONSES }, () => answer),
      );
    }
    return echoAnswer(context);
  };
  faux.setResponses(Array.from({ length: QUEUED_RESPONSES }, () => answer));
  const models = createModels();
  models.setProvider(faux.provider);
  return { models };
}
