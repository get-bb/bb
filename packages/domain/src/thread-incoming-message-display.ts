import { z } from "zod";

export const threadIncomingMessageDisplayValues = ["full", "compact"] as const;
export const threadIncomingMessageDisplaySchema = z.enum(
  threadIncomingMessageDisplayValues,
);
export type ThreadIncomingMessageDisplay = z.infer<
  typeof threadIncomingMessageDisplaySchema
>;

export const threadMessagePresentationValues = [
  "message",
  "notification",
] as const;
export const threadMessagePresentationSchema = z.enum(
  threadMessagePresentationValues,
);
export type ThreadMessagePresentation = z.infer<
  typeof threadMessagePresentationSchema
>;

interface QueuedMessagePresentationFields {
  originPluginId: string | null;
  presentation: ThreadMessagePresentation;
}

export function queuedMessagePresentationsCanGroup(
  first: QueuedMessagePresentationFields,
  other: QueuedMessagePresentationFields,
): boolean {
  if (first.presentation !== other.presentation) return false;
  return (
    first.presentation === "message" ||
    first.originPluginId === other.originPluginId
  );
}
