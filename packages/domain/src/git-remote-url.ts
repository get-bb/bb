import { z } from "zod";

export const GIT_REMOTE_URL_MAX_LENGTH = 2048;

export const EMPTY_GIT_REMOTE_URL_MESSAGE = "Git remote URL cannot be empty.";
export const GIT_REMOTE_URL_TOO_LONG_MESSAGE = `Git remote URL must be at most ${GIT_REMOTE_URL_MAX_LENGTH} characters.`;
export const GIT_REMOTE_URL_WHITESPACE_MESSAGE =
  "Git remote URL cannot contain spaces, line breaks, or control characters.";
export const GIT_REMOTE_URL_LEADING_DASH_MESSAGE =
  'Git remote URL cannot start with "-".';
export const GIT_REMOTE_URL_HELPER_MESSAGE =
  "Git remote helper addresses (transport::address) are not supported.";
export const GIT_REMOTE_URL_INVALID_URL_MESSAGE =
  "Git remote URL is not a valid URL.";
export const GIT_REMOTE_URL_MISSING_HOST_MESSAGE =
  "Git remote URL must include a host.";
export const GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE =
  'Git remote URL host and user cannot start with "-".';
export const GIT_REMOTE_URL_CREDENTIALS_MESSAGE =
  "Git remote URL cannot include embedded HTTP(S) credentials or passwords. Configure Git credentials instead.";
export const GIT_REMOTE_URL_MISSING_PATH_MESSAGE =
  "Git remote URL must include a repository path.";
export const GIT_REMOTE_URL_FILE_HOST_MESSAGE =
  "A file:// Git remote URL cannot name a remote host.";
export const GIT_REMOTE_URL_LOCAL_PATH_MESSAGE =
  "Local paths are not supported as Git remote URLs. Use a file:// URL instead.";
export const GIT_REMOTE_URL_UNSUPPORTED_MESSAGE =
  "Git remote URL must use a lowercase https://, http://, ssh://, git://, git+ssh://, ssh+git://, or file:// URL, or SCP-style like git@github.com:org/repo.git.";

const SUPPORTED_URL_SCHEMES = new Set([
  "https",
  "http",
  "ssh",
  "git",
  "git+ssh",
  "ssh+git",
  "file",
]);

const HTTP_URL_SCHEMES = new Set(["http", "https"]);
const PROTOCOL_TYPO_HOSTS = new Set(["http", "https", "ssh", "file"]);

const FORBIDDEN_CHARACTER_PATTERN = /[\s\p{Cc}\p{Cf}\p{Z}]/u;
const URL_SCHEME_PATTERN = /^(?<scheme>[A-Za-z][A-Za-z0-9+.-]*):\/\//u;
const REMOTE_HELPER_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*::/u;
const SCP_LIKE_PATTERN =
  /^(?:(?<user>[^/:[\]]+)@)?(?<host>\[[^\]/@]+\]|[^@/:[\]]+):(?<path>.*)$/u;
const LOCAL_PATH_PATTERN =
  /^(?:\/|\\|\.{1,2}(?:[/\\]|$)|~|[A-Za-z]:(?:[/\\]|$))/u;

export function normalizeGitRemoteUrlInput(value: string): string {
  return value.trim();
}

function decodeUrlComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isMissingRepositoryPath(path: string): boolean {
  return path === "" || path === "/";
}

function isValidBracketedIpv6Host(host: string): boolean {
  try {
    const parsed = new URL(`ssh://${host}/x`);
    return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]");
  } catch {
    return false;
  }
}

function getUrlValidationMessage(value: string, scheme: string): string | null {
  if (!SUPPORTED_URL_SCHEMES.has(scheme)) {
    return GIT_REMOTE_URL_UNSUPPORTED_MESSAGE;
  }
  const restAfterScheme = value.slice(scheme.length + 3);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return GIT_REMOTE_URL_INVALID_URL_MESSAGE;
  }
  if (HTTP_URL_SCHEMES.has(scheme)) {
    if (url.username !== "" || url.password !== "") {
      return GIT_REMOTE_URL_CREDENTIALS_MESSAGE;
    }
  } else if (url.password !== "") {
    return GIT_REMOTE_URL_CREDENTIALS_MESSAGE;
  }
  if (scheme === "file") {
    if (url.hostname !== "" && url.hostname !== "localhost") {
      return GIT_REMOTE_URL_FILE_HOST_MESSAGE;
    }
    return isMissingRepositoryPath(url.pathname)
      ? GIT_REMOTE_URL_MISSING_PATH_MESSAGE
      : null;
  }
  if (url.hostname === "") {
    return GIT_REMOTE_URL_MISSING_HOST_MESSAGE;
  }
  if (restAfterScheme.startsWith("/")) {
    return GIT_REMOTE_URL_INVALID_URL_MESSAGE;
  }
  if (
    decodeUrlComponent(url.hostname).startsWith("-") ||
    decodeUrlComponent(url.username).startsWith("-")
  ) {
    return GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE;
  }
  return isMissingRepositoryPath(url.pathname)
    ? GIT_REMOTE_URL_MISSING_PATH_MESSAGE
    : null;
}

function getScpLikeValidationMessage(match: RegExpExecArray): string | null {
  const user = match.groups?.user;
  const host = match.groups?.host ?? "";
  const path = match.groups?.path ?? "";
  if (user === undefined && /^[A-Za-z]$/u.test(host)) {
    return GIT_REMOTE_URL_LOCAL_PATH_MESSAGE;
  }
  if (user === undefined && PROTOCOL_TYPO_HOSTS.has(host.toLowerCase())) {
    return GIT_REMOTE_URL_INVALID_URL_MESSAGE;
  }
  if (host.startsWith("[") && !isValidBracketedIpv6Host(host)) {
    return GIT_REMOTE_URL_INVALID_URL_MESSAGE;
  }
  if (host.startsWith("-") || user?.startsWith("-")) {
    return GIT_REMOTE_URL_DASH_COMPONENT_MESSAGE;
  }
  if (path.startsWith(":")) {
    return GIT_REMOTE_URL_UNSUPPORTED_MESSAGE;
  }
  if (isMissingRepositoryPath(path)) {
    return GIT_REMOTE_URL_MISSING_PATH_MESSAGE;
  }
  return null;
}

export function getGitRemoteUrlValidationMessage(value: string): string | null {
  if (value === "") {
    return EMPTY_GIT_REMOTE_URL_MESSAGE;
  }
  if (value.length > GIT_REMOTE_URL_MAX_LENGTH) {
    return GIT_REMOTE_URL_TOO_LONG_MESSAGE;
  }
  if (FORBIDDEN_CHARACTER_PATTERN.test(value)) {
    return GIT_REMOTE_URL_WHITESPACE_MESSAGE;
  }
  if (value.startsWith("-")) {
    return GIT_REMOTE_URL_LEADING_DASH_MESSAGE;
  }
  if (REMOTE_HELPER_PATTERN.test(value)) {
    return GIT_REMOTE_URL_HELPER_MESSAGE;
  }
  const schemeMatch = URL_SCHEME_PATTERN.exec(value);
  if (schemeMatch?.groups?.scheme !== undefined) {
    return getUrlValidationMessage(value, schemeMatch.groups.scheme);
  }
  if (LOCAL_PATH_PATTERN.test(value)) {
    return GIT_REMOTE_URL_LOCAL_PATH_MESSAGE;
  }
  const scpLikeMatch = SCP_LIKE_PATTERN.exec(value);
  if (scpLikeMatch) {
    return getScpLikeValidationMessage(scpLikeMatch);
  }
  return GIT_REMOTE_URL_UNSUPPORTED_MESSAGE;
}

export const gitRemoteUrlInputSchema = z
  .string()
  .transform(normalizeGitRemoteUrlInput)
  .superRefine((value, ctx) => {
    const message = getGitRemoteUrlValidationMessage(value);
    if (message !== null) {
      ctx.addIssue({ code: "custom", message });
    }
  });
