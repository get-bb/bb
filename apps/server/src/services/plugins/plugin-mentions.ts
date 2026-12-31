import type { PromptInput } from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { ActingFor } from "../access/principal.js";
import { resolvePluginMention } from "./plugin-agent-contributions.js";

type PluginMentionResource = Extract<
  Extract<PromptInput, { type: "text" }>["mentions"][number]["resource"],
  { kind: "plugin" }
>;

interface PluginMention {
  resource: PluginMentionResource;
  trigger: string;
}

const PLUGIN_MENTION_TRIGGERS = new Set(["@", "#", "$", "!", "~"]);

function triggerAt(text: string, start: number): string {
  const character = text.charAt(start);
  return PLUGIN_MENTION_TRIGGERS.has(character) ? character : "@";
}

function collectPluginMentions(input: readonly PromptInput[]): PluginMention[] {
  const seen = new Set<string>();
  const mentions: PluginMention[] = [];
  for (const item of input) {
    if (item.type !== "text") continue;
    for (const mention of item.mentions) {
      const resource = mention.resource;
      if (resource.kind !== "plugin") continue;
      const key = `${resource.pluginId}::${resource.itemId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      mentions.push({ resource, trigger: triggerAt(item.text, mention.start) });
    }
  }
  return mentions;
}

export async function resolvePluginMentionContextInputs(
  input: readonly PromptInput[],
  sender: ActingFor | null,
): Promise<PromptInput[]> {
  const mentions = collectPluginMentions(input);
  if (mentions.length === 0) return [];
  const contextInputs: PromptInput[] = [];
  for (const { resource, trigger } of mentions) {
    const result = await resolvePluginMention({
      pluginId: resource.pluginId,
      itemId: resource.itemId,
      sender,
    });
    if (!result.ok) {
      throw new ApiError(
        422,
        "plugin_mention_resolve_failed",
        `Could not resolve ${trigger}${resource.label} (plugin "${resource.pluginId}"): ${result.error}`,
      );
    }
    contextInputs.push({
      type: "text",
      text: `Context for ${trigger}${resource.label} (resolved by plugin "${resource.pluginId}"):\n\n${result.context}`,
      mentions: [],
      visibility: "agent-only",
    });
    for (const image of result.images) {
      if (image.context?.trim()) {
        contextInputs.push({
          type: "text",
          text: image.context,
          mentions: [],
          visibility: "agent-only",
        });
      }
      contextInputs.push({
        ...(image.type === "image"
          ? { type: "image" as const, url: image.url }
          : { type: "localImage" as const, path: image.path }),
        visibility: "agent-only",
      });
    }
  }
  return contextInputs;
}
