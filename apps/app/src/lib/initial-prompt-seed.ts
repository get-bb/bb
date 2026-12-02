import type { ComposerInsertPart, ComposerMention } from "@get-bb/plugin-sdk";
import { composerDraftFromInsertParts } from "@get-bb/plugin-sdk/internal/composer-draft-transforms";
import {
  promptMentionResourceFromComposerMention,
  promptTextMentionFromComposerMention,
  serializedTextForPromptMentionResource,
} from "@bb/client-core";
import type { InitialPromptSeed } from "@/components/promptbox/mentions/initial-prompt-draft";

export function mentionText(mention: ComposerMention): string {
  return serializedTextForPromptMentionResource(
    promptMentionResourceFromComposerMention(mention),
  );
}

export function initialPromptSeedFromComposer(
  initialPrompt: string | readonly ComposerInsertPart[],
  pluginId: string | null,
): InitialPromptSeed {
  if (typeof initialPrompt === "string") return initialPrompt;
  const draft = composerDraftFromInsertParts(initialPrompt, {
    pluginId,
    mentionText,
  });
  return {
    text: draft.text,
    mentions: draft.mentions.map(promptTextMentionFromComposerMention),
  };
}
