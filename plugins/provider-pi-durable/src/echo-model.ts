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
export const ECHO_CONTEXT_WINDOW = 128_000;
const ECHO_TOKENS_PER_SECOND = 60;
const QUEUED_RESPONSES = 16;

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

function messageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block: { type?: unknown; text?: unknown }) =>
      block.type === "text" && typeof block.text === "string" ? block.text : "",
    )
    .join("");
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
  const said = messageText(conversation[lastUserIndex]?.content).trim();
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
