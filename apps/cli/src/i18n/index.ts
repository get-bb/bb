import type { Command } from "commander";
import {
  enMessages,
  jaCommandDescriptions,
  jaMessages,
  type MessageKey,
} from "./catalog.js";
import { jaStrings } from "./ja-strings.js";
import { getLocale } from "./locale.js";

export {
  getLocale,
  hasLocaleArg,
  isCliLocale,
  normalizeLocale,
  resolveLocale,
  setLocale,
  SUPPORTED_LOCALES,
  type CliLocale,
} from "./locale.js";
export type { MessageKey } from "./catalog.js";

export function t(
  key: MessageKey,
  vars: Readonly<Record<string, string | number>> = {},
): string {
  const template = getLocale() === "ja" ? jaMessages[key] : enMessages[key];
  return template.replace(/\{(\w+)\}/gu, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

export function translateDescription(description: string): string {
  if (getLocale() === "en") return description;
  return (
    jaCommandDescriptions[description] ?? jaStrings[description] ?? description
  );
}

export function localizeProgram(program: Command): void {
  if (getLocale() === "en") return;
  program.description(translateDescription(program.description()));
  for (const command of program.commands) {
    command.description(translateDescription(command.description()));
    for (const argument of command.registeredArguments) {
      const description = argument.description;
      if (description !== undefined && description.length > 0) {
        argument.description = translateDescription(description);
      }
    }
    for (const option of command.options) {
      const description = option.description;
      if (description !== undefined && description.length > 0) {
        option.description = translateDescription(description);
      }
    }
    localizeProgram(command);
  }
}

export function localizeHelpText(text: string): string {
  if (getLocale() === "en") return text;
  return text
    .replace(/^Usage:/gmu, "使用方法:")
    .replace(/^Global Options:/gmu, "グローバルオプション:")
    .replace(/^Options:/gmu, "オプション:")
    .replace(/^Commands:/gmu, "コマンド:")
    .replace(/^Arguments:/gmu, "引数:")
    .replace(/\bdisplay help for command\b/gu, "コマンドのヘルプを表示")
    .replace(/\boutput the version number\b/gu, "バージョン番号を出力")
    .replace(/\(default: ([^)]*)\)/gu, "（デフォルト：$1）")
    .replace(/\(choices: ([^)]*)\)/gu, "（選択肢：$1）")
    .replace(/\(required\)/gu, "（必須）");
}

export function localizeCommanderErrorText(text: string): string {
  if (getLocale() === "en") return text;
  return text
    .replace(/^error: /gmu, "エラー: ")
    .replace(/\bunknown command\b/gu, "不明なコマンド")
    .replace(/\bunknown option\b/gu, "不明なオプション")
    .replace(/\bmissing required argument\b/gu, "必須引数がありません")
    .replace(/\btoo many arguments\b/gu, "引数が多すぎます")
    .replace(
      /\(add --help for additional information\)/gu,
      "（詳細は --help を参照してください）",
    );
}
