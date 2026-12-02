export const SUPPORTED_SERVER_LOCALES = ["en", "ja"] as const;

export type ServerLocale = (typeof SUPPORTED_SERVER_LOCALES)[number];

export function normalizeServerLocale(
  value: string | undefined,
): ServerLocale | null {
  if (!value) return null;
  const language = value
    .trim()
    .toLowerCase()
    .split(/[._@-]/u)[0];
  return language === "ja" || language === "en" ? language : null;
}

interface ResolveServerLocaleArgs {
  acceptLanguage?: string | undefined;
  env?: Readonly<Record<string, string | undefined>>;
}

export function resolveServerLocale({
  acceptLanguage,
  env = process.env,
}: ResolveServerLocaleArgs = {}): ServerLocale {
  for (const entry of acceptLanguage?.split(",") ?? []) {
    const [tag, ...parameters] = entry.trim().split(";");
    const quality = parameters
      .map((parameter) => parameter.trim())
      .find((parameter) => parameter.startsWith("q="));
    if (quality && Number(quality.slice(2)) === 0) continue;
    const locale = normalizeServerLocale(tag);
    if (locale) return locale;
  }
  for (const value of [env.BB_LANG, env.LC_ALL, env.LC_MESSAGES, env.LANG]) {
    const locale = normalizeServerLocale(value);
    if (locale) return locale;
  }
  return "en";
}
