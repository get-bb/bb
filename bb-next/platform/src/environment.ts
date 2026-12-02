/**
 * What of the platform's environment a backend is given (docs/protocol/2-calls.md, hop 2): the
 * variables the platform sets, the few every program needs, how the machine reaches the network,
 * and what the app's manifest names in `backend.env`. Nothing else.
 */
import { delimiter, dirname } from "node:path";

/** The variables the platform sets for a backend. A manifest may not name one. */
export const platformSets = [
  "PORT",
  "BB_APP",
  "BB_WORKSPACE",
  "BB_PLATFORM_URL",
  "BB_PUBLIC_URL",
  "BB_OPEN_URL",
  "BB_JWKS_URL",
  "BB_DATA_DIR",
  "BB_APP_TOKEN",
] as const;

/** Passed to every backend when set: what any program needs, and the way to the network. */
const always = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TZ",
  "LANG",
  "LANGUAGE",
  "LC_*",
  "XDG_*",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

/** A variable's name, or a prefix of one ending in `*`. */
const namePattern = /^[A-Za-z_][A-Za-z0-9_]*\*?$/;

const matches = (pattern: string, name: string) =>
  pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

/** Why a manifest's `backend.env` is refused, or undefined if it is fine. */
export const envProblem = (value: unknown): string | undefined => {
  if (
    !Array.isArray(value) ||
    !value.every((name) => typeof name === "string" && namePattern.test(name))
  ) {
    return `"backend.env" must be a list of variable names, or prefixes ending in "*" ("DOCODE_*").`;
  }
  for (const pattern of value as string[]) {
    const taken = platformSets.find((name) => matches(pattern, name));
    if (taken !== undefined) {
      return `"backend.env" names ${pattern}, but the platform sets ${taken} itself.`;
    }
  }
  return undefined;
};

/** The prefix of the variables meant for one app: `BB_DO_CODE_` for `do-code`. */
export const appPrefix = (appId: string) => `BB_${appId.toUpperCase().replaceAll("-", "_")}_`;

/**
 * A backend's environment: from `source` (the platform's own), only what page 2 allows, what is
 * named for the app (`BB_<APP>_...`, never the platform's own `BB_NEXT_...`) and what `wanted`
 * names; then `given`, the platform's own variables for it, which nothing overrides.
 */
export const backendEnvironment = (
  source: Record<string, string | undefined>,
  appId: string,
  wanted: ReadonlyArray<string>,
  given: Record<string, string>,
) => {
  const own = appPrefix(appId);
  const patterns = [...always, ...wanted, ...(own === "BB_NEXT_" ? [] : [`${own}*`])];
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (patterns.some((pattern) => matches(pattern, name))) env[name] = value;
  }
  // `node` in a start command is the Node the platform runs on.
  env["PATH"] = [dirname(process.execPath), source["PATH"]].filter(Boolean).join(delimiter);
  return { ...env, ...given };
};
