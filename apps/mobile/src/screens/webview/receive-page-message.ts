import { classifyShellDocument } from "@bb/client-core";
import {
  parsePageToShellMessage,
  type PageToShellMessage,
  type ParsedPageMessage,
} from "@bb/mobile-bridge";

const THREAD_DOCUMENT_ONLY: ReadonlySet<PageToShellMessage["type"]> = new Set([
  "chrome",
  "action-sheet",
]);

export interface ReceivedPageMessage {
  data: string;
  url: string;
  isTopFrame?: boolean;
}

export type ReceivedMessage =
  | ParsedPageMessage
  | { ok: false; reason: string; refused: PageToShellMessage };

function clearsChrome(message: PageToShellMessage): boolean {
  return message.type === "chrome" && message.snapshot.items.length === 0;
}

export function receivePageMessage(
  event: ReceivedPageMessage,
  serverUrl: string | null,
): ReceivedMessage {
  const parsed = parsePageToShellMessage(event.data);
  if (!parsed.ok || !THREAD_DOCUMENT_ONLY.has(parsed.message.type)) {
    return parsed;
  }
  if (event.isTopFrame !== true) {
    return {
      ok: false,
      reason: `${parsed.message.type} accepted only from the main frame`,
    };
  }
  if (clearsChrome(parsed.message)) return parsed;
  if (
    serverUrl !== null &&
    classifyShellDocument(event.url, serverUrl) === "thread"
  ) {
    return parsed;
  }
  return {
    ok: false,
    reason: `${parsed.message.type} accepted only from a thread document`,
    refused: parsed.message,
  };
}
