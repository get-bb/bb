import {
  parsePageToShellMessage,
  type PageToShellMessage,
  type ParsedPageMessage,
} from "@bb/mobile-bridge";
import { isAppDocumentUrl } from "@/lib/shell";

const APP_DOCUMENT_ONLY: ReadonlySet<PageToShellMessage["type"]> = new Set([
  "chrome",
  "action-sheet",
]);

export interface ReceivedPageMessage {
  data: string;
  url: string;
  isTopFrame?: boolean;
}

export function receivePageMessage(
  event: ReceivedPageMessage,
  serverUrl: string | null,
): ParsedPageMessage {
  const parsed = parsePageToShellMessage(event.data);
  if (!parsed.ok || !APP_DOCUMENT_ONLY.has(parsed.message.type)) return parsed;
  if (event.isTopFrame !== true) {
    return {
      ok: false,
      reason: `${parsed.message.type} accepted only from the main frame`,
    };
  }
  if (serverUrl === null || !isAppDocumentUrl(event.url, serverUrl)) {
    return {
      ok: false,
      reason: `${parsed.message.type} accepted only from the app document`,
    };
  }
  return parsed;
}
