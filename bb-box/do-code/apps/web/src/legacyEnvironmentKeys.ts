// do-code: while the web app could reach several servers, it kept what it
// remembers of a thread or project in this browser under `<environment>:<id>`. Do Code's web
// reaches one server and keys them by id; these read the older keys, so drafts, panels and the
// rest carry over.
// Do Code's server named its environment `do-code-<uuid>`, and the web later called it `primary`,
// so only those prefixes are taken off: an id may itself hold a colon.
const LEGACY_ENVIRONMENT_PREFIX =
  /^(?:do-code-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|primary):/;

/** A thread or project key without the environment it used to name first. */
export function withoutLegacyEnvironment(key: string): string {
  return key.replace(LEGACY_ENVIRONMENT_PREFIX, "");
}

/** A record keyed by thread or project, its keys without their environment. */
export function withoutLegacyEnvironmentKeys<V>(
  record: Readonly<Record<string, V>>,
): Record<string, V> {
  const next: Record<string, V> = {};
  for (const [key, value] of Object.entries(record)) {
    const migrated = withoutLegacyEnvironment(key);
    // A key already without one is newer than its older twin.
    if (migrated !== key && Object.hasOwn(record, migrated)) continue;
    next[migrated] = value;
  }
  return next;
}
