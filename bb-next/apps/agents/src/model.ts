/**
 * The model the chat agent talks with. With `ANTHROPIC_API_KEY` set, Anthropic through pi
 * (`BB_AGENTS_MODEL`, default claude-sonnet-5-5). Otherwise the echo model, which answers
 * "You said: <text>" a few characters at a time, about 40 ms apart, so a reply being written can
 * be seen and tested.
 */
import type { Message } from "@earendil-works/pi-ai";
import { createModels, createProvider, type Models } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import {
  createFauxCore,
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxText,
} from "@earendil-works/pi-ai/providers/faux";
import type { ModelRef } from "@earendil-works/pi-durable";

export interface ModelChoice {
  readonly models: Models;
  readonly model: ModelRef;
  readonly echo: boolean;
}

/**
 * What the model is given for one member's message: a JSON object of who wrote it and what they
 * wrote, so nothing in the text can pass for another writer.
 */
export const forModel = (name: string, text: string) =>
  JSON.stringify({ from: name.replace(/\s+/g, " ").trim() || "Someone", text });

const textOf = (message: Message): string => {
  const content = (message as { content: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: { type: string; text?: string }) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("");
};

/** "You said: " and the text of the newest member message. */
const echoAnswer: FauxResponseFactory = (context) => {
  const last = [...context.messages].reverse().find((message) => message.role === "user");
  const said = last === undefined ? "" : textOf(last);
  let text = said;
  try {
    text = (JSON.parse(said) as { text: string }).text;
  } catch {
    // Not one of ours: echo it as it is.
  }
  return fauxAssistantMessage(fauxText(`You said: ${text}`));
};

const echoProvider = () => {
  const core = createFauxCore({
    api: "echo",
    provider: "echo",
    models: [{ id: "echo", name: "Echo", contextWindow: 1_000_000, maxTokens: 64_000 }],
    // A piece is one token of four characters; 25 a second is one every 40 ms.
    tokensPerSecond: 25,
    tokenSize: { min: 1, max: 1 },
  });
  // One answer per request, queued as the request arrives, so two requests never share one.
  const stream: typeof core.stream = (model, context, options) => {
    core.appendResponses([echoAnswer]);
    return core.stream(model, context, options);
  };
  return createProvider({
    id: core.provider,
    name: "Echo",
    auth: { apiKey: { name: "echo", resolve: async () => ({ auth: {} }) } },
    models: core.models,
    api: {
      stream,
      streamSimple: stream,
      fetchDeferred: core.fetchDeferred,
      cancelDeferred: core.cancelDeferred,
    },
  });
};

export const chooseModel = (env: NodeJS.ProcessEnv): ModelChoice => {
  const models = createModels();
  if ((env["ANTHROPIC_API_KEY"] ?? "") !== "") {
    models.setProvider(anthropicProvider());
    const modelId = env["BB_AGENTS_MODEL"] || "claude-sonnet-5-5";
    return { models, model: { provider: "anthropic", modelId }, echo: false };
  }
  models.setProvider(echoProvider());
  return { models, model: { provider: "echo", modelId: "echo" }, echo: true };
};
