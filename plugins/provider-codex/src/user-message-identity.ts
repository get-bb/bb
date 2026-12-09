import type { CodexHandledThreadItem } from "./schemas.js";

export function codexBbUserMessageId(args: {
  providerThreadId: string;
  clientRequestId: string;
}): string {
  return `${bbUserMessagePrefix(args.providerThreadId)}${args.clientRequestId}`;
}

export function codexExternalUserMessageText(args: {
  providerThreadId: string;
  item: Extract<CodexHandledThreadItem, { type: "userMessage" }>;
}): string | null {
  if (
    !args.item.clientId ||
    args.item.clientId.startsWith(bbUserMessagePrefix(args.providerThreadId))
  ) {
    return null;
  }
  const text = args.item.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
  return text.trim().length > 0 ? text : null;
}

function bbUserMessagePrefix(providerThreadId: string): string {
  return `bb:${encodeURIComponent(providerThreadId)}:`;
}
