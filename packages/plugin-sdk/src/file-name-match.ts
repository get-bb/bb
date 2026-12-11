function patternRegExp(pattern: string): RegExp {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "i");
}

function literalLength(pattern: string): number {
  return pattern.replaceAll("*", "").length;
}

/**
 * The entry of `names` that best matches the file at `path`, compared by the
 * file's name and ignoring case, or null when none does. An entry is a whole
 * file name such as `Dockerfile`, or a pattern where `*` stands for any run
 * of characters, such as `.env.*`. An exact name beats every pattern, and a
 * pattern with more characters besides `*` beats a shorter one. bb routes a
 * file to the openers whose `experimental_filenames` contain this entry.
 */
export function experimental_matchFileName(
  path: string,
  names: readonly string[],
): string | null {
  const name = path.split(/[\\/]/).at(-1) ?? path;
  let best: string | null = null;
  for (const candidate of names) {
    const isPattern = candidate.includes("*");
    if (
      isPattern
        ? !patternRegExp(candidate).test(name)
        : candidate.toLowerCase() !== name.toLowerCase()
    ) {
      continue;
    }
    if (!isPattern) return candidate;
    if (
      best === null ||
      literalLength(candidate) > literalLength(best) ||
      (literalLength(candidate) === literalLength(best) && candidate < best)
    ) {
      best = candidate;
    }
  }
  return best;
}
