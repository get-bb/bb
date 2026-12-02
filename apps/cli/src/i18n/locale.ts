export const SUPPORTED_LOCALES = ["en", "ja"] as const;

export type CliLocale = (typeof SUPPORTED_LOCALES)[number];

const LOCALE_ENV_VARS = ["BB_LANG", "LC_ALL", "LC_MESSAGES", "LANG"] as const;

export function isCliLocale(value: string): value is CliLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function normalizeLocale(value: string | undefined): CliLocale | null {
  if (value === undefined) return null;
  const primary = value
    .trim()
    .toLowerCase()
    .split(/[._@-]/u)[0];
  return primary !== undefined && isCliLocale(primary) ? primary : null;
}

function localeFromArgv(argv: readonly string[]): CliLocale | null {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") break;
    if (token === "--lang") {
      const value = argv[index + 1];
      return value === undefined ? null : normalizeLocale(value);
    }
    if (token.startsWith("--lang=")) {
      return normalizeLocale(token.slice("--lang=".length));
    }
  }
  return null;
}

export function hasLocaleArg(
  argv: readonly string[] = process.argv.slice(2),
): boolean {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") break;
    if (token === "--lang" || token.startsWith("--lang=")) return true;
  }
  return false;
}

export function resolveLocale(
  input: {
    argv?: readonly string[];
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): CliLocale {
  const argv = input.argv ?? process.argv.slice(2);
  const env = input.env ?? process.env;
  const fromArgv = localeFromArgv(argv);
  if (fromArgv !== null) return fromArgv;
  for (const name of LOCALE_ENV_VARS) {
    const locale = normalizeLocale(env[name]);
    if (locale !== null) return locale;
  }
  return "en";
}

let activeLocale: CliLocale | null = null;

export function getLocale(): CliLocale {
  activeLocale ??= resolveLocale();
  return activeLocale;
}

export function setLocale(locale: CliLocale | null): void {
  activeLocale = locale;
}
