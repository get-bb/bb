import { createContext, useContext } from "react";
import type { PromptTextMention } from "@bb/domain";
import type { IndexedPromptMention } from "@bb/markdown";
import { PromptMentionPill } from "@/components/thread/timeline/ConversationMessageMentions.js";
import type { PromptMentionLinkResolver } from "@bb/client-core";

export interface MarkdownPromptMentions {
  mentions: readonly PromptTextMention[];
  resolveMentionLink?: PromptMentionLinkResolver;
}

export interface PromptMentionsContextValue {
  mentions: readonly IndexedPromptMention[];
  resolveMentionLink?: PromptMentionLinkResolver;
}

interface PromptMentionElementProps {
  "data-mention-index"?: string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "bb-prompt-mention": PromptMentionElementProps;
    }
  }
}

export const EMPTY_PROMPT_MENTIONS: PromptMentionsContextValue = {
  mentions: [],
};

export const PromptMentionsContext = createContext<PromptMentionsContextValue>(
  EMPTY_PROMPT_MENTIONS,
);

export function PromptMentionElement(props: PromptMentionElementProps) {
  const { mentions, resolveMentionLink } = useContext(PromptMentionsContext);
  const rawIndex = props["data-mention-index"];
  if (rawIndex === undefined) {
    return null;
  }
  const mention = mentions[Number(rawIndex)];
  if (mention === undefined) {
    return null;
  }
  return (
    <PromptMentionPill
      resource={mention.resource}
      resolveMentionLink={resolveMentionLink}
      serializedText={mention.serializedText}
    />
  );
}
