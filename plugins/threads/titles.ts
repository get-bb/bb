import {
  promptInputText,
  removeCommandMentionsFromPromptInput,
  type PromptInput,
  type PromptMentionCommandTrigger,
} from "@bb/domain";
import { renderTemplate } from "@bb/templates";
import { countWords, truncateWithEllipsis } from "@bb/text-utils";
import type { AiServices, Client } from "@get-bb/plugin";
import type { ThreadTitles } from "@get-bb/plugin/bb-only";

type Service = Client<typeof ThreadTitles>;
type Request = Parameters<Service["suggest"]>[0];

const MIN_TITLE_GENERATION_WORDS = 5;
const MAX_TITLE_PROMPT_WIDTH = 4000;
const MAX_TITLE_TASK_WIDTH = 2000;
const MAX_TITLE_FOLLOW_UP_WIDTH = 600;
const MAX_TITLE_AGENT_REPLY_WIDTH = 125;

interface InvokedPromptCommand {
  name: string;
  trigger: PromptMentionCommandTrigger;
}

export function collectInvokedPromptCommands(
  input: readonly PromptInput[],
): InvokedPromptCommand[] {
  const seen = new Set<string>();
  return input.flatMap((part) =>
    part.type === "text"
      ? part.mentions.flatMap((mention) => {
          if (mention.resource.kind !== "command") {
            return [];
          }
          const { name, trigger } = mention.resource;
          const key = `${trigger}${name}`;
          if (seen.has(key)) {
            return [];
          }
          seen.add(key);
          return [{ name, trigger }];
        })
      : [],
  );
}

function promptTextWithoutCommands(
  input: readonly PromptInput[],
  commands: InvokedPromptCommand[],
): string {
  return promptInputText(
    commands.reduce<readonly PromptInput[]>(
      (remaining, command) =>
        removeCommandMentionsFromPromptInput(remaining, command),
      input,
    ),
  );
}

function formatInvokedCommands(commands: InvokedPromptCommand[]): string {
  return commands
    .map((command) => `${command.trigger}${command.name}`)
    .join(", ");
}

export function shouldGenerateThreadTitle(
  input: readonly PromptInput[],
): boolean {
  const text = promptInputText(input);
  if (text.length === 0) {
    return false;
  }

  if (collectInvokedPromptCommands(input).length > 0) {
    return true;
  }

  return (
    countWords(text, { limit: MIN_TITLE_GENERATION_WORDS }) >=
    MIN_TITLE_GENERATION_WORDS
  );
}

function titlePromptText(input: readonly PromptInput[]): string {
  const commands = collectInvokedPromptCommands(input);
  const body = promptTextWithoutCommands(input, commands);
  return body.length > 0 ? body : promptInputText(input);
}

function formatListItems(
  texts: readonly string[],
  maxWidth: number,
): string | null {
  const lines = texts.flatMap((text) => {
    const normalized = text.replace(/\s+/gu, " ").trim();
    return normalized.length > 0
      ? [`- ${truncateWithEllipsis(normalized, maxWidth)}`]
      : [];
  });
  return lines.length > 0 ? lines.join("\n") : null;
}

export function titlePrompt({ input, later }: Request): string | null {
  if (!promptInputText(input)) return null;
  const commands = collectInvokedPromptCommands(input);
  const followUps =
    later &&
    formatListItems(
      later.followUps.map(promptInputText),
      MAX_TITLE_FOLLOW_UP_WIDTH,
    );
  const agentReplies =
    later && formatListItems(later.agentReplies, MAX_TITLE_AGENT_REPLY_WIDTH);
  return renderTemplate("generateThreadMetadata", {
    cleanedPrompt: truncateWithEllipsis(
      titlePromptText(input),
      followUps || agentReplies ? MAX_TITLE_TASK_WIDTH : MAX_TITLE_PROMPT_WIDTH,
    ),
    ...(commands.length > 0
      ? { invokedCommands: formatInvokedCommands(commands) }
      : {}),
    ...(followUps ? { followUps } : {}),
    ...(agentReplies ? { agentReplies } : {}),
    ...(later?.currentTitle ? { currentTitle: later.currentTitle } : {}),
  });
}

export type TitleAi = Pick<Client<typeof AiServices>, "complete">;

export function createTitles(aiServices: () => TitleAi | undefined): Service {
  return {
    async suggest(request) {
      const prompt = titlePrompt(request);
      if (prompt === null)
        return {
          ok: false,
          reason: "no-text",
          message: "There is no text to make a title from",
        };
      if (!request.later && !shouldGenerateThreadTitle(request.input))
        return {
          ok: false,
          reason: "too-short",
          message: "The message is short enough to be its own title",
        };
      const ai = aiServices();
      if (!ai)
        return { ok: false, reason: "off", message: "AI services are off" };
      const reply = await ai.complete({
        task: "thread-title",
        label: request.later
          ? "Thread title regeneration"
          : "Thread title generation",
        log: { threadId: request.threadId },
        prompt,
      });
      if (!reply.ok)
        return { ok: false, reason: reply.reason, message: reply.message };
      const title = reply.text.trim();
      return title
        ? { ok: true, title }
        : {
            ok: false,
            reason: "failed",
            message: reply.service.displayName + " returned an empty title",
          };
    },
  };
}
