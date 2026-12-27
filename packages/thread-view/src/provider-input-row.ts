import { messageId } from "./format-helpers.js";

export const PROVIDER_INPUT_MESSAGE_KIND = "provider-input";

export function isProviderInputRow(row: {
  id: string;
  threadId: string;
}): boolean {
  return row.id.startsWith(
    messageId(row.threadId, PROVIDER_INPUT_MESSAGE_KIND, ""),
  );
}
