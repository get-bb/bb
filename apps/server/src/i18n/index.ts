import { jaServerMessages, jaServerPatterns } from "./server-messages.js";
import type { ServerLocale } from "./locale.js";

export {
  normalizeServerLocale,
  resolveServerLocale,
  SUPPORTED_SERVER_LOCALES,
  type ServerLocale,
} from "./locale.js";

const extraJaMessages: Readonly<Record<string, string>> = {
  "Internal server error": "サーバー内部エラーが発生しました",
  "Not found": "見つかりません",
  Unauthorized: "認証されていません",
  "Malformed JSON in request body": "リクエスト本文の JSON が不正です",
};

export function localizeServerMessage(
  message: string,
  locale: ServerLocale,
): string {
  if (locale !== "ja") return message;
  const exact = extraJaMessages[message] ?? jaServerMessages[message];
  if (exact !== undefined) return exact;
  for (const pattern of jaServerPatterns) {
    const match = pattern.regex.exec(message);
    if (!match) continue;
    return pattern.template.replace(
      /\{\{(\d+)\}\}/gu,
      (_whole, index: string) => match[Number(index) + 1] ?? "",
    );
  }
  return message;
}
