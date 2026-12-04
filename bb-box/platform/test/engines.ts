/** All engines used by the post-merge matrix. */
export const everyEngine = ["chromium", "firefox", "webkit"] as const;
export type Engine = (typeof everyEngine)[number];

/**
 * The engines this run uses: `BB_BOX_ENGINES`, a comma list (`chromium`, or
 * `chromium,webkit`), Chromium when it is not set. Set all three for the post-merge checks.
 */
export const engines: readonly Engine[] = (() => {
  const given = process.env["BB_BOX_ENGINES"]?.trim();
  if (given === undefined || given === "") return ["chromium"];
  const names = given.split(",").map((name) => name.trim());
  const unknown = names.filter(
    (name) => !(everyEngine as readonly string[]).includes(name),
  );
  if (unknown.length > 0 || names.length === 0) {
    throw new Error(
      `BB_BOX_ENGINES names ${unknown.join(", ")}: it takes ${everyEngine.join(", ")}.`,
    );
  }
  return everyEngine.filter((engine) => names.includes(engine));
})();
