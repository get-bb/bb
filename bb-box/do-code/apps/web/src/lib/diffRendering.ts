import type { FileDiffMetadata } from "@pierre/diffs/types";

// do-code: the themes are pierre-light and pierre-dark made readable on Do Code's code blocks
// (doCodeSyntaxTheme.ts, registered by whatever highlights before it highlights).
const DIFF_THEME_NAMES = {
  light: "do-code-light",
  dark: "do-code-dark",
} as const;

export type DiffThemeName =
  (typeof DIFF_THEME_NAMES)[keyof typeof DIFF_THEME_NAMES];

export function resolveDiffThemeName(theme: "light" | "dark"): DiffThemeName {
  return theme === "dark" ? DIFF_THEME_NAMES.dark : DIFF_THEME_NAMES.light;
}

const FNV_OFFSET_BASIS_32 = 0x811c9dc5;
const FNV_PRIME_32 = 0x01000193;
const SECONDARY_HASH_SEED = 0x9e3779b9;
const SECONDARY_HASH_MULTIPLIER = 0x85ebca6b;

export function fnv1a32(
  input: string,
  seed = FNV_OFFSET_BASIS_32,
  multiplier = FNV_PRIME_32,
): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, multiplier) >>> 0;
  }
  return hash >>> 0;
}

export function buildPatchCacheKey(
  patch: string,
  scope = "diff-panel",
): string {
  const normalizedPatch = patch.trim();
  const primary = fnv1a32(
    normalizedPatch,
    FNV_OFFSET_BASIS_32,
    FNV_PRIME_32,
  ).toString(36);
  const secondary = fnv1a32(
    normalizedPatch,
    SECONDARY_HASH_SEED,
    SECONDARY_HASH_MULTIPLIER,
  ).toString(36);
  return `${scope}:${normalizedPatch.length}:${primary}:${secondary}`;
}

export type RenderablePatch =
  | {
      kind: "files";
      files: FileDiffMetadata[];
      sourceFiles: FileDiffMetadata[];
    }
  | {
      kind: "raw";
      text: string;
      reason: string;
    };

export interface DiffLineStat {
  additions: number;
  deletions: number;
}

export function getDiffLineStat(
  files: ReadonlyArray<FileDiffMetadata>,
): DiffLineStat {
  return files.reduce<DiffLineStat>(
    (total, file) => {
      for (const hunk of file.hunks) {
        total.additions += hunk.additionLines;
        total.deletions += hunk.deletionLines;
      }

      return total;
    },
    { additions: 0, deletions: 0 },
  );
}

/**
 * The file's own name. Git quotes and escapes a name holding a tab, a newline, a quote or a
 * backslash, and the parser decodes it, so this is the name the host knows the file by.
 */
export function resolveFileDiffPath(fileDiff: FileDiffMetadata): string {
  return fileDiff.name ?? fileDiff.prevName ?? "";
}

export function resolveFileDiffPreviousPath(
  fileDiff: FileDiffMetadata,
): string {
  return fileDiff.prevName ?? fileDiff.name ?? "";
}

/**
 * A type change (regular file to symlink) arrives as a deletion and an addition
 * of the same path, so the change type is part of the identity.
 */
export function buildFileDiffIdentityKey(fileDiff: FileDiffMetadata): string {
  return `${resolveFileDiffPreviousPath(fileDiff)}\u0000${resolveFileDiffPath(fileDiff)}\u0000${fileDiff.type}`;
}

export function buildFileDiffRenderKey(fileDiff: FileDiffMetadata): string {
  const cacheKey = fileDiff.cacheKey;
  if (!cacheKey) return `${fileDiff.prevName ?? "none"}:${fileDiff.name}`;

  return cacheKey.endsWith(":hydrated")
    ? cacheKey.slice(0, -":hydrated".length)
    : cacheKey;
}

function hashFileDiffPart(
  hash: number,
  value: string | number | boolean | undefined,
): number {
  const serialized = value === undefined ? "undefined" : String(value);
  const withLength = fnv1a32(`${typeof value}:${serialized.length}:`, hash);
  return fnv1a32(serialized, withLength);
}

/**
 * Pierre's cache key includes the whole patch, so using it here would repaint
 * every file when one changes.
 */
export function buildFileDiffContentVersion(
  fileDiff: FileDiffMetadata,
): number {
  let hash = FNV_OFFSET_BASIS_32;
  const append = (value: string | number | boolean | undefined) => {
    hash = hashFileDiffPart(hash, value);
  };

  append(fileDiff.name);
  append(fileDiff.prevName);
  append(fileDiff.lang);
  append(fileDiff.newObjectId);
  append(fileDiff.prevObjectId);
  append(fileDiff.mode);
  append(fileDiff.prevMode);
  append(fileDiff.type);
  append(fileDiff.isPartial);
  append(fileDiff.splitLineCount);
  append(fileDiff.unifiedLineCount);

  for (const line of fileDiff.additionLines) append(line);
  for (const line of fileDiff.deletionLines) append(line);
  for (const hunk of fileDiff.hunks) {
    append(hunk.collapsedBefore);
    append(hunk.additionStart);
    append(hunk.additionCount);
    append(hunk.additionLines);
    append(hunk.additionLineIndex);
    append(hunk.deletionStart);
    append(hunk.deletionCount);
    append(hunk.deletionLines);
    append(hunk.deletionLineIndex);
    append(hunk.hunkContext);
    append(hunk.hunkSpecs);
    append(hunk.splitLineStart);
    append(hunk.splitLineCount);
    append(hunk.unifiedLineStart);
    append(hunk.unifiedLineCount);
    append(hunk.noEOFCRAdditions);
    append(hunk.noEOFCRDeletions);
    for (const content of hunk.hunkContent) {
      append(content.type);
      append(content.additionLineIndex);
      append(content.deletionLineIndex);
      append(content.type === "change" ? content.additions : content.lines);
      append(content.type === "change" ? content.deletions : undefined);
    }
  }

  return hash;
}

export function getDiffCollapseIconClassName(
  fileDiff: FileDiffMetadata,
): string {
  switch (fileDiff.type) {
    case "new":
      return "text-[var(--diffs-addition-base)]";
    case "deleted":
      return "text-[var(--diffs-deletion-base)]";
    // do-code: an edited file's chevron is plain; only a new or a deleted file is coloured
    // (the modified blue was the one saturated blue on the screen).
    case "change":
    case "rename-pure":
    case "rename-changed":
    default:
      return "text-muted-foreground/80";
  }
}

export const DIFF_SURFACE_THEME_UNSAFE_CSS = `
[data-diffs-header],
[data-diff],
[data-file],
[data-error-wrapper],
[data-virtualizer-buffer] {
  --diffs-header-font-family: var(--font-sans) !important;
  --diffs-font-family: var(--font-mono) !important;
  --diffs-bg: var(--code-background) !important;
  --diffs-light-bg: var(--code-background) !important;
  --diffs-dark-bg: var(--code-background) !important;
  --diffs-token-light-bg: transparent;
  --diffs-token-dark-bg: transparent;

  /* Gutter, context, and row tints all derive from the code surface the diff
     body sits on — mixing from the canvas leaves the gutter looking unthemed
     when a palette separates the two. */
  --diffs-bg-context-override: color-mix(in srgb, var(--code-background) 97%, var(--code-foreground));
  --diffs-bg-hover-override: color-mix(in srgb, var(--code-background) 94%, var(--code-foreground));
  --diffs-bg-separator-override: color-mix(
    in srgb,
    var(--code-background) 95%,
    var(--code-foreground)
  );
  --diffs-bg-buffer-override: color-mix(in srgb, var(--code-background) 90%, var(--code-foreground));

  /* do-code: a changed line is filled at about an eighth of its colour in light and a sixth in
     dark, so the change reads at a glance and the syntax still reads over it. Pierre mixes
     these targets into the surface itself (12% in light, 20% in dark; 9% and 15% under the
     line numbers), so they are the colour, not a tint of it: a tint here was mixed twice
     and came out under 2%. */
  --diffs-bg-addition-override: light-dark(
    var(--diff-addition),
    color-mix(in srgb, var(--code-background) 20%, var(--diff-addition-fill, var(--diff-addition)))
  );
  --diffs-bg-addition-number-override: var(--diffs-bg-addition-override);
  --diffs-bg-addition-hover-override: color-mix(in srgb, var(--code-background) 85%, var(--diff-addition));
  --diffs-bg-addition-emphasis-override: color-mix(
    in srgb,
    var(--code-background) 68%,
    var(--diff-addition-fill, var(--diff-addition))
  );

  --diffs-bg-deletion-override: light-dark(
    color-mix(in srgb, var(--code-background) 12%, var(--diff-deletion)),
    color-mix(in srgb, var(--code-background) 20%, var(--diff-deletion-fill, var(--diff-deletion)))
  );
  --diffs-bg-deletion-number-override: var(--diffs-bg-deletion-override);
  --diffs-bg-deletion-hover-override: color-mix(
    in srgb,
    var(--code-background) 85%,
    var(--diff-deletion)
  );
  --diffs-bg-deletion-emphasis-override: color-mix(
    in srgb,
    var(--code-background) 68%,
    var(--diff-deletion-fill, var(--diff-deletion))
  );

  background-color: var(--diffs-bg) !important;
  color: var(--code-foreground) !important;
}

/* do-code: the code surface is painted once, by the diffs-container around these layers
   (index.css), so a tint over it (a theme's translucent code colour) is not stacked thicker
   by each layer. The sticky file header is solid, so code scrolls under it unseen. */
:is([data-diff], [data-file], [data-virtualizer-buffer], [data-code], [data-content]) {
  background-color: transparent !important;
}
[data-diffs-header] {
  background-color: var(--diffs-bg);
}
`;
