import {
  isHostPathWithin,
  isWindowsHostPath,
  isWindowsUncHostPath,
  normalizeHostPath,
} from "@bb/domain";

export interface MarkdownLineRange {
  endLineNumber: number;
  startLineNumber: number;
}

export type MarkdownEditorOpenTargetId =
  | "cursor"
  | "devin-desktop"
  | "vscode"
  | "vscode-insiders";

export interface MarkdownLocalFileLink {
  lineRange: MarkdownLineRange | null;
  machine: string | null;
  openTargetId: MarkdownEditorOpenTargetId | null;
  path: string;
}

const EDITOR_FILE_URL_OPEN_TARGET_IDS = new Map<
  string,
  MarkdownEditorOpenTargetId
>([
  ["cursor", "cursor"],
  ["devin", "devin-desktop"],
  ["vscode", "vscode"],
  ["vscode-insiders", "vscode-insiders"],
  ["windsurf", "devin-desktop"],
]);

export const EDITOR_FILE_URL_SCHEMES = [
  ...EDITOR_FILE_URL_OPEN_TARGET_IDS.keys(),
];

interface MarkdownTrustedAbsoluteLocalFileLinkRouting {
  kind: "trusted-host";
}

interface MarkdownContainedAbsoluteLocalFileLinkRouting {
  kind: "contained";
  rootPath: string;
}

export type MarkdownAbsoluteLocalFileLinkRouting =
  | MarkdownTrustedAbsoluteLocalFileLinkRouting
  | MarkdownContainedAbsoluteLocalFileLinkRouting;

export interface MarkdownRelativeLocalFileLinkRouting {
  baseDir: string;
  rootPath: string;
}

export interface MarkdownLocalFilePath {
  lineRange: MarkdownLineRange | null;
  path: string;
}

export interface MarkdownWrittenFilePath extends MarkdownLocalFilePath {
  machine: string | null;
}

interface MachinePrefixedText {
  machine: string;
  rest: string;
}

interface LocalFileUrlParts {
  openTargetId: MarkdownEditorOpenTargetId | null;
  path: string;
}

interface LocalFilePathValidationArgs {
  requireLikelyFileBasename: boolean;
  path: string;
}

interface ParseLineRangeArgs {
  endValue: string | undefined;
  startValue: string;
}

interface ResolveRelativeLocalFileHrefArgs extends MarkdownRelativeLocalFileLinkRouting {
  href: string | undefined;
}

interface ParseLocalFileHrefArgs {
  absoluteLinks: MarkdownAbsoluteLocalFileLinkRouting;
  href: string | undefined;
}

interface IsLinkContainedInRootArgs {
  link: MarkdownLocalFileLink;
  rootPath: string;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parsePositiveInteger(value: string): number | null {
  if (!/^[0-9]+$/u.test(value)) {
    return null;
  }
  const parsedValue = Number(value);
  return Number.isSafeInteger(parsedValue) && parsedValue > 0
    ? parsedValue
    : null;
}

function parseLineRange({
  endValue,
  startValue,
}: ParseLineRangeArgs): MarkdownLineRange | null {
  const startLineNumber = parsePositiveInteger(startValue);
  if (startLineNumber === null) {
    return null;
  }
  const endLineNumber =
    endValue === undefined ? startLineNumber : parsePositiveInteger(endValue);
  if (endLineNumber === null) {
    return null;
  }
  return startLineNumber > endLineNumber
    ? null
    : { endLineNumber, startLineNumber };
}

function parseLineSuffix(value: string): MarkdownLocalFilePath | null {
  const hashLineMatch = value.match(
    /#L([0-9]+)(?:C[0-9]+)?(?:-L?([0-9]+)(?:C[0-9]+)?)?$/u,
  );
  if (hashLineMatch) {
    const lineRange = parseLineRange({
      endValue: hashLineMatch[2],
      startValue: hashLineMatch[1] ?? "",
    });
    if (lineRange === null) {
      return null;
    }

    return {
      lineRange,
      path: value.slice(0, hashLineMatch.index),
    };
  }

  const hashIndex = value.indexOf("#");
  if (hashIndex !== -1) {
    const fragment = value.slice(hashIndex + 1);
    if (
      fragment.length === 0 ||
      fragment.includes("/") ||
      fragment.includes("#")
    ) {
      return null;
    }

    return {
      lineRange: null,
      path: value.slice(0, hashIndex),
    };
  }

  const colonLineRangeMatch = value.match(/:([0-9]+)-([0-9]+)$/u);
  if (colonLineRangeMatch) {
    const lineRange = parseLineRange({
      endValue: colonLineRangeMatch[2],
      startValue: colonLineRangeMatch[1] ?? "",
    });
    if (lineRange === null) {
      return null;
    }

    return {
      lineRange,
      path: value.slice(0, colonLineRangeMatch.index),
    };
  }

  const colonLineColumnMatch = value.match(/:([0-9]+):[0-9]+$/u);
  if (colonLineColumnMatch) {
    const lineRange = parseLineRange({
      endValue: undefined,
      startValue: colonLineColumnMatch[1] ?? "",
    });
    if (lineRange === null) {
      return null;
    }

    return {
      lineRange,
      path: value.slice(0, colonLineColumnMatch.index),
    };
  }

  const colonLineMatch = value.match(/:([0-9]+)$/u);
  if (colonLineMatch) {
    const lineRange = parseLineRange({
      endValue: undefined,
      startValue: colonLineMatch[1] ?? "",
    });
    if (lineRange === null) {
      return null;
    }

    return {
      lineRange,
      path: value.slice(0, colonLineMatch.index),
    };
  }

  return {
    lineRange: null,
    path: value,
  };
}

export function isWindowsDriveLocalFilePath(path: string): boolean {
  return (
    path.length > 2 && isWindowsHostPath(path) && !isWindowsUncHostPath(path)
  );
}

function isAbsoluteLocalFilePathStart(path: string): boolean {
  return (
    (path.startsWith("/") && !path.startsWith("//")) ||
    isWindowsDriveLocalFilePath(path)
  );
}

function removeSlashBeforeWindowsDrive(path: string): string {
  return path.startsWith("/") && isWindowsDriveLocalFilePath(path.slice(1))
    ? path.slice(1)
    : path;
}

function hasLikelyFileBasename(path: string): boolean {
  const segments = isWindowsDriveLocalFilePath(path)
    ? path.split(/[\\/]/u)
    : path.split("/");
  const basename = segments[segments.length - 1] ?? "";
  return basename.startsWith(".") || basename.includes(".");
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && codePoint < 0x20) {
      return true;
    }
  }

  return false;
}

function isValidAbsoluteLocalFilePath({
  path,
  requireLikelyFileBasename,
}: LocalFilePathValidationArgs): boolean {
  return (
    isAbsoluteLocalFilePathStart(path) &&
    path !== "/" &&
    !path.endsWith("/") &&
    !(isWindowsDriveLocalFilePath(path) && path.endsWith("\\")) &&
    !path.includes("\n") &&
    !path.includes("\r") &&
    !path.includes("?") &&
    !path.includes("#") &&
    !hasControlCharacter(path) &&
    (!requireLikelyFileBasename || hasLikelyFileBasename(path))
  );
}

function parseAbsoluteLocalFileHref(
  href: string,
  requireLikelyFileBasename: boolean,
): MarkdownLocalFilePath | null {
  if (
    href.length === 0 ||
    href.trim() !== href ||
    !isAbsoluteLocalFilePathStart(href)
  ) {
    return null;
  }

  const parsed = parseLineSuffix(safeDecodeURIComponent(href));
  if (parsed === null) {
    return null;
  }
  const path = removeSlashBeforeWindowsDrive(parsed.path);
  return isValidAbsoluteLocalFilePath({ path, requireLikelyFileBasename })
    ? { ...parsed, path }
    : null;
}

const URI_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;

const HOME_RELATIVE_PATH_PATTERN = /^~(?:[^/]*\/|$)/u;

const MACHINE_PREFIX_PATTERN =
  /^([A-Za-z0-9][A-Za-z0-9._-]*):(?=\/(?!\/)|~\/)/u;

const NON_MACHINE_URL_SCHEMES = new Set([
  "file",
  "http",
  "https",
  ...EDITOR_FILE_URL_SCHEMES,
]);

export function splitMachinePrefix(text: string): MachinePrefixedText | null {
  const machine = MACHINE_PREFIX_PATTERN.exec(text)?.[1];
  if (
    machine === undefined ||
    /^[A-Za-z]$/u.test(machine) ||
    NON_MACHINE_URL_SCHEMES.has(machine.toLowerCase())
  ) {
    return null;
  }
  return { machine, rest: text.slice(machine.length + 1) };
}

export function resolveRelativeLocalFileHref({
  baseDir,
  href,
  rootPath,
}: ResolveRelativeLocalFileHrefArgs): string | null {
  if (!href) {
    return null;
  }

  const decodedHref = safeDecodeURIComponent(href);
  const parsedHref = parseLineSuffix(decodedHref);
  if (
    href.trim() !== href ||
    decodedHref.trim() !== decodedHref ||
    parsedHref === null ||
    parsedHref.path.length === 0 ||
    parsedHref.path.startsWith("/") ||
    HOME_RELATIVE_PATH_PATTERN.test(parsedHref.path) ||
    parsedHref.path.startsWith("#") ||
    parsedHref.path.startsWith("?") ||
    URI_SCHEME_PATTERN.test(parsedHref.path)
  ) {
    return null;
  }

  const normalizedBaseDir = normalizeHostPath(baseDir);
  const normalizedRootPath = normalizeHostPath(rootPath);
  if (
    normalizedBaseDir === null ||
    normalizedRootPath === null ||
    !isHostPathWithin({
      candidatePath: normalizedBaseDir,
      rootPath: normalizedRootPath,
    })
  ) {
    return null;
  }

  const joinedPath =
    normalizedBaseDir === "/"
      ? `/${parsedHref.path}`
      : `${normalizedBaseDir}/${parsedHref.path}`;
  const normalizedHrefPath = normalizeHostPath(joinedPath);
  if (
    normalizedHrefPath === null ||
    !isHostPathWithin({
      candidatePath: normalizedHrefPath,
      rootPath: normalizedRootPath,
    })
  ) {
    return null;
  }

  return `${normalizedHrefPath}${decodedHref.slice(parsedHref.path.length)}`;
}

function isLinkContainedInRoot({
  link,
  rootPath,
}: IsLinkContainedInRootArgs): MarkdownLocalFileLink | null {
  const normalizedPath = normalizeHostPath(link.path);
  if (normalizedPath === null) {
    return null;
  }

  if (
    !isHostPathWithin({
      candidatePath: normalizedPath,
      rootPath,
    })
  ) {
    return null;
  }

  return {
    ...link,
    path: normalizedPath,
  };
}

function parseLocalFileUrl(href: string): LocalFileUrlParts | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.search.length > 0) {
    return null;
  }
  if (url.protocol === "file:") {
    return url.host.length > 0
      ? null
      : { openTargetId: null, path: url.pathname + url.hash };
  }
  const openTargetId = EDITOR_FILE_URL_OPEN_TARGET_IDS.get(
    url.protocol.slice(0, -1),
  );
  if (
    openTargetId === undefined ||
    url.host !== "file" ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0
  ) {
    return null;
  }
  return { openTargetId, path: url.pathname };
}

export function parseLocalFileHref({
  absoluteLinks,
  href,
}: ParseLocalFileHrefArgs): MarkdownLocalFileLink | null {
  if (!href) {
    return null;
  }

  const prefixed = splitMachinePrefix(href);
  if (prefixed !== null) {
    const parts =
      absoluteLinks.kind === "trusted-host"
        ? parseAbsoluteLocalFileHref(prefixed.rest, true)
        : null;
    return parts === null || isWindowsDriveLocalFilePath(parts.path)
      ? null
      : { ...parts, machine: prefixed.machine, openTargetId: null };
  }

  const isUrl =
    URI_SCHEME_PATTERN.test(href) && !isWindowsDriveLocalFilePath(href);
  const urlParts = isUrl ? parseLocalFileUrl(href) : null;
  if (isUrl && urlParts === null) {
    return null;
  }
  const parts = parseAbsoluteLocalFileHref(
    urlParts?.path ?? href,
    absoluteLinks.kind === "trusted-host" && !isUrl,
  );
  const link =
    parts === null
      ? null
      : {
          ...parts,
          machine: null,
          openTargetId: urlParts?.openTargetId ?? null,
        };

  if (link === null || absoluteLinks.kind === "trusted-host") {
    return link;
  }

  return isLinkContainedInRoot({
    link,
    rootPath: absoluteLinks.rootPath,
  });
}

function encodeFileUrlPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function buildLineRangeAnchorFragment(
  lineRange: MarkdownLineRange | null,
): string {
  if (lineRange === null) {
    return "";
  }
  if (lineRange.startLineNumber === lineRange.endLineNumber) {
    return `#L${lineRange.startLineNumber}`;
  }
  return `#L${lineRange.startLineNumber}-L${lineRange.endLineNumber}`;
}

export function buildLocalFileAnchorHref(
  link: MarkdownLocalFileLink | null,
  originalHref: string | undefined,
): string | undefined {
  if (link !== null && link.machine !== null) {
    return originalHref;
  }
  if (link && isWindowsDriveLocalFilePath(link.path)) {
    const [drive = "", ...segments] = link.path.split(/[\\/]+/u);
    return `file:///${drive}/${segments
      .map(encodeURIComponent)
      .join("/")}${buildLineRangeAnchorFragment(link.lineRange)}`;
  }
  if (!link || !link.path.startsWith("/")) {
    return originalHref;
  }

  return `file://${encodeFileUrlPath(link.path)}${buildLineRangeAnchorFragment(
    link.lineRange,
  )}`;
}

function withoutMachine(
  file: MarkdownLocalFilePath | null,
): MarkdownWrittenFilePath | null {
  return file === null ? null : { ...file, machine: null };
}

export function parseWrittenLocalFilePath(
  href: string,
): MarkdownWrittenFilePath | null {
  if (href.length === 0 || href.trim() !== href) {
    return null;
  }
  const prefixed = splitMachinePrefix(href);
  if (prefixed !== null) {
    const file = parseAbsoluteLocalFileHref(prefixed.rest, false);
    return file === null || !file.path.startsWith("/")
      ? null
      : { ...file, machine: prefixed.machine };
  }
  const urlParts =
    URI_SCHEME_PATTERN.test(href) && !isWindowsDriveLocalFilePath(href)
      ? parseLocalFileUrl(href)
      : null;
  if (urlParts !== null) {
    return withoutMachine(parseAbsoluteLocalFileHref(urlParts.path, false));
  }
  if (isAbsoluteLocalFilePathStart(href)) {
    return withoutMachine(parseAbsoluteLocalFileHref(href, false));
  }
  const decoded = safeDecodeURIComponent(href);
  const parsed = parseLineSuffix(decoded);
  if (
    decoded.trim() !== decoded ||
    parsed === null ||
    parsed.path.length === 0 ||
    parsed.path.startsWith("/") ||
    HOME_RELATIVE_PATH_PATTERN.test(parsed.path) ||
    URI_SCHEME_PATTERN.test(parsed.path) ||
    /[\n\r?#]/u.test(parsed.path) ||
    hasControlCharacter(parsed.path)
  ) {
    return null;
  }
  return { ...parsed, machine: null };
}

export function parseWrittenHomeFilePath(
  text: string,
): MarkdownWrittenFilePath | null {
  const prefixed = splitMachinePrefix(text);
  const written = prefixed?.rest ?? text;
  if (!written.startsWith("~/")) {
    return null;
  }
  const parsed = parseAbsoluteLocalFileHref(written.slice(1), false);
  return parsed === null || !parsed.path.startsWith("/")
    ? null
    : {
        ...parsed,
        path: `~${parsed.path}`,
        machine: prefixed?.machine ?? null,
      };
}
