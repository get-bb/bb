import { jaUiMessages } from "./ui-messages";

export type UiLocale = "en" | "ja";

export const UI_LOCALE_STORAGE_KEY = "bb.uiLocale";

const SUPPORTED_UI_LOCALES: readonly UiLocale[] = ["en", "ja"];

const MESSAGES_GLOBAL_KEY = "__bbUiMessages";

let messages: Readonly<Record<string, string>> = {};
let locale: UiLocale | undefined;

function currentMessages(): Readonly<Record<string, string>> {
  return (
    (globalThis as Record<string, unknown>)[MESSAGES_GLOBAL_KEY] as
      | Readonly<Record<string, string>>
      | undefined
  ) ?? messages;
}

function normalize(value: unknown): UiLocale | null {
  if (typeof value !== "string") return null;
  const language = value
    .trim()
    .toLowerCase()
    .split(/[._@-]/u)[0];
  return SUPPORTED_UI_LOCALES.find((entry) => entry === language) ?? null;
}

function injectedLocale(): UiLocale | null {
  if (typeof window === "undefined") return null;
  return normalize((window as { __BB_LOCALE__?: unknown }).__BB_LOCALE__);
}

function storedLocale(): UiLocale | null {
  try {
    return normalize(localStorage.getItem(UI_LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function queryLocale(): UiLocale | null {
  if (typeof window === "undefined") return null;
  return normalize(new URLSearchParams(window.location.search).get("lang"));
}

function browserLocale(): UiLocale | null {
  if (typeof navigator === "undefined") return null;
  for (const language of navigator.languages ?? [navigator.language]) {
    const normalized = normalize(language);
    if (normalized) return normalized;
  }
  return null;
}

export function resolveInitialUiLocale(): UiLocale {
  return (
    queryLocale() ??
    storedLocale() ??
    injectedLocale() ??
    browserLocale() ??
    "en"
  );
}

export function getUiLocale(): UiLocale {
  locale ??= resolveInitialUiLocale();
  return locale;
}

export function uiLocaleTag(): string {
  return getUiLocale() === "ja" ? "ja-JP" : "en-US";
}

export function setUiMessages(next: Readonly<Record<string, string>>): void {
  messages = next;
  (globalThis as Record<string, unknown>)[MESSAGES_GLOBAL_KEY] = next;
}

export function setUiLocale(next: UiLocale): void {
  locale = next;
  try {
    localStorage.setItem(UI_LOCALE_STORAGE_KEY, next);
  } catch {}
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
  }
}

export function tr(text: string): string {
  if (getUiLocale() !== "ja") return text;
  const leading = /^\s/u.test(text) ? " " : "";
  const trailing = /\s$/u.test(text) ? " " : "";
  const key = text.replace(/\s+/gu, " ").trim();
  return leading + (currentMessages()[key] ?? jaUiMessages[key] ?? key) + trailing;
}
