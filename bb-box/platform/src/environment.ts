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
  "BB_APP_SECRET",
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
  pattern.endsWith("*")
    ? name.startsWith(pattern.slice(0, -1))
    : name === pattern;

/** The platform's own variables (settings.ts): never given to a backend. */
const platformPrefix = "BB_BOX_";

/** Whether a pattern could match a variable of the platform's own (`BB_BOX_...`). */
const reachesPlatform = (pattern: string) =>
  pattern.endsWith("*")
    ? pattern.slice(0, -1).startsWith(platformPrefix) ||
      platformPrefix.startsWith(pattern.slice(0, -1))
    : pattern.startsWith(platformPrefix);

/** Why a manifest's `backend.env` is refused, or undefined if it is fine. */
export const envProblem = (value: unknown): string | undefined => {
  if (
    !Array.isArray(value) ||
    !value.every((name) => typeof name === "string" && namePattern.test(name))
  ) {
    return `"backend.env" must be a list of variable names, or prefixes ending in "*" ("DOCODE_*").`;
  }
  for (const pattern of value as string[]) {
    if (reachesPlatform(pattern)) {
      return `"backend.env" names ${pattern}, which could take the platform's own ${platformPrefix}... variables.`;
    }
    const taken = platformSets.find((name) => matches(pattern, name));
    if (taken !== undefined) {
      return `"backend.env" names ${pattern}, but the platform sets ${taken} itself.`;
    }
  }
  return undefined;
};

/** The prefix of the variables meant for one app: `BB_DO_CODE_` for `do-code`. */
export const appPrefix = (appId: string) =>
  `BB_${appId.toUpperCase().replaceAll("-", "_")}_`;

/** Why an app's id is refused for the variables it would be given, or undefined. */
export const appIdProblem = (appId: string) =>
  appPrefix(appId).startsWith(platformPrefix)
    ? `the id "${appId}" would be given the platform's own variables (${platformPrefix}...): choose another.`
    : undefined;

/**
 * A backend's environment: from `source` (the platform's own), only what page 2 allows, what is
 * named for the app and what `wanted` names, and never the platform's own `BB_BOX_...`; then
 * `given`, the platform's own variables for it, which nothing overrides.
 *
 * What is named for the app is `BB_<APP>_...`, unless a longer prefix of another installed app
 * (`installed`) also fits: `BB_NOTES_UI_THEME` is for `notes-ui`, not for `notes` too.
 */
export const backendEnvironment = (
  source: Record<string, string | undefined>,
  appId: string,
  wanted: ReadonlyArray<string>,
  given: Record<string, string>,
  installed: ReadonlyArray<string> = [appId],
) => {
  const own = appPrefix(appId);
  const longer = installed
    .map(appPrefix)
    .filter((prefix) => prefix.length > own.length && prefix.startsWith(own));
  const isOwn = (name: string) =>
    name.startsWith(own) && !longer.some((prefix) => name.startsWith(prefix));
  const patterns = [...always, ...wanted];
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || name.startsWith(platformPrefix)) continue;
    if (isOwn(name) || patterns.some((pattern) => matches(pattern, name)))
      env[name] = value;
  }
  // `node` in a start command is the Node the platform runs on.
  env["PATH"] = [dirname(process.execPath), source["PATH"]]
    .filter(Boolean)
    .join(delimiter);
  return { ...env, ...given };
};

/**
 * Passed to a build when set (docs/installing-apps.md, "Builds"): what any program needs and the
 * way to the network, and nothing of the person's own (their home, their configuration).
 */
const forBuilds = [
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TZ",
  "LANG",
  "LANGUAGE",
  "LC_*",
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

/**
 * A build's environment, made for it rather than inherited: from `source` (the platform's own)
 * only the few of `forBuilds`, never a secret of the platform's or a token of the app's; `node`
 * and `npm` the ones beside the Node the platform runs on, first on `PATH`; a home and npm's
 * cache of its own (`home`, `cache`, under the data folder); and nothing that makes npm leave out
 * devDependencies (no `NODE_ENV`, no `npm_config_*` but those set here).
 */
export const buildEnvironment = (
  source: Record<string, string | undefined>,
  home: string,
  cache: string,
  node = process.execPath,
) => {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (forBuilds.some((pattern) => matches(pattern, name))) env[name] = value;
  }
  env["PATH"] = [dirname(node), source["PATH"]].filter(Boolean).join(delimiter);
  return {
    ...env,
    HOME: home,
    npm_config_cache: cache,
    // A build on a server asks nothing of the network it does not need.
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
  };
};
