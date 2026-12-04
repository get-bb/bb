/**
 * Two environments for one command, laid one over the other: `given` (what the credentials give)
 * under `own` (what the command or a nearer giver already has). A variable in both is `own`'s,
 * except git's own configuration from the environment (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`,
 * `GIT_CONFIG_VALUE_<n>`): those are numbered entries, so taking one side's would drop the
 * other's. There `own`'s entries are kept as they are, under the same numbers, and `given`'s are
 * added after them. Git reads them in that order, as it reads its files before them: a key that
 * takes many values (`http.<url>.extraHeader`) has both sides', and of two for the same address
 * and key that take one, the one given wins.
 *
 * A side whose entries are not whole (a count that is not a number, a key missing) is taken as
 * plain variables, `own`'s winning, as for any other.
 */
export function layEnv(
  given: Readonly<Record<string, string>>,
  own: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (own === undefined) return { ...given };
  const added = gitEntries(given);
  const kept = gitEntries(own);
  if (
    added === null ||
    kept === null ||
    added.length === 0 ||
    kept.length === 0
  )
    return { ...given, ...own };
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(given))
    if (!GIT_CONFIG.test(name)) out[name] = value;
  Object.assign(out, own);
  out["GIT_CONFIG_COUNT"] = String(kept.length + added.length);
  added.forEach(([key, value], at) => {
    out[`GIT_CONFIG_KEY_${kept.length + at}`] = key;
    out[`GIT_CONFIG_VALUE_${kept.length + at}`] = value;
  });
  return out;
}

const GIT_CONFIG = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/;

/** The entries git would read from an environment: none, or null where they are not whole. */
function gitEntries(
  env: Readonly<Record<string, string>>,
): [string, string][] | null {
  const count = env["GIT_CONFIG_COUNT"];
  if (count === undefined) {
    return Object.keys(env).some((name) => GIT_CONFIG.test(name)) ? null : [];
  }
  if (!/^\d+$/.test(count) || Number(count) > 1000) return null;
  const entries: [string, string][] = [];
  for (let at = 0; at < Number(count); at++) {
    const key = env[`GIT_CONFIG_KEY_${at}`];
    if (key === undefined) return null;
    entries.push([key, env[`GIT_CONFIG_VALUE_${at}`] ?? ""]);
  }
  return entries;
}
