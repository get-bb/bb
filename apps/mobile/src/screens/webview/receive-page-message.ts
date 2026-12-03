import {
  parsePageToShellMessage,
  type PageToShellMessage,
  type ParsedPageMessage,
} from "@bb/mobile-bridge";

const MAIN_FRAME_ONLY: ReadonlySet<PageToShellMessage["type"]> = new Set([
  "chrome",
  "action-sheet",
]);

export interface ReceivedPageMessage {
  data: string;
  isTopFrame?: boolean;
}

export function receivePageMessage(
  event: ReceivedPageMessage,
): ParsedPageMessage {
  const parsed = parsePageToShellMessage(event.data);
  if (!parsed.ok) return parsed;
  if (MAIN_FRAME_ONLY.has(parsed.message.type) && event.isTopFrame !== true) {
    return {
      ok: false,
      reason: `${parsed.message.type} accepted only from the main frame`,
    };
  }
  return parsed;
}
