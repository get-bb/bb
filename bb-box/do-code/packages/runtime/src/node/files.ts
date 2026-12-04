/**
 * The file an actor's database is in, by the actor's name. The name is percent-encoded and its
 * `%` written as `=`, which percent-encoding never leaves in a name, so two names never share a
 * file. Not `%` itself: a program that opens the file by a `file:` address reads `%3A` as `:`
 * and opens another file.
 */
export const actorFileName = (name: string) =>
  `${encodeURIComponent(name).replaceAll("%", "=")}.sqlite`;

/** The actor a file is of, by its name on disk; undefined for a file that is not an actor's. */
export function actorNameOf(fileName: string): string | undefined {
  if (!fileName.endsWith(".sqlite") || fileName === INDEX_FILE)
    return undefined;
  try {
    return decodeURIComponent(
      fileName.slice(0, -".sqlite".length).replaceAll("=", "%"),
    );
  } catch {
    return undefined;
  }
}

/** The namespace's own database, beside its actors' files: their alarms. */
export const INDEX_FILE = "_alarms.sqlite";

export const INDEX_TABLES = [
  "CREATE TABLE IF NOT EXISTS alarms (name TEXT PRIMARY KEY, at INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 0) STRICT",
];

/** The files that go with an actor's database. */
export const DATABASE_SUFFIXES = ["", "-wal", "-shm", "-journal"];
