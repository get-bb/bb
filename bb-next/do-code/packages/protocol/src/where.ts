// A "where" hint: the project and the machine a person picked for a new thread before
// writing. It binds nothing. It is put in front of the model with the thread's first message,
// as one sentence, and is shown under that message; the agent still decides where it works.

export type WhereHint = {
  /** The repository, by the name a thread's row shows it under. */
  repository?: string;
  /** `owner/name`, as the repository's remote names it. */
  remote?: string;
  /** The machine, by name. */
  machine?: string;
  /** A new sandbox of the thread's own, in place of a machine by name. */
  newSandbox?: boolean;
  /** Where a thread last worked on the repository, on that machine. */
  path?: string;
};

/** One line a person or a model reads: no line breaks or control characters, and an end. */
const line = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const said = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return said === "" ? undefined : said;
};

/**
 * A hint as it came from a client, read leniently and cut to what it may hold. Undefined when
 * it says nothing: neither a repository nor somewhere to run.
 */
export function whereHintOf(value: unknown): WhereHint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const given = value as Record<string, unknown>;
  const repository = line(given.repository, 100);
  const remote = line(given.remote, 200);
  const newSandbox = given.newSandbox === true;
  const machine = newSandbox ? undefined : line(given.machine, 100);
  const path = line(given.path, 400);
  if (repository === undefined && machine === undefined && !newSandbox) return undefined;
  return {
    ...(repository === undefined ? {} : { repository }),
    ...(repository === undefined || remote === undefined ? {} : { remote }),
    ...(machine === undefined ? {} : { machine }),
    ...(newSandbox ? { newSandbox } : {}),
    // A path is where the repository was, on the machine: it says nothing without both.
    ...(repository === undefined || machine === undefined || path === undefined ? {} : { path }),
  };
}

/** The hint in a few words, as it is shown: "storefront-web on studio". */
export function whereHintLabel(where: WhereHint): string {
  const on = where.newSandbox === true ? "a new sandbox" : where.machine;
  if (where.repository === undefined) return on ?? "";
  return on === undefined ? where.repository : `${where.repository} on ${on}`;
}

/**
 * The hint as the model is told it, with the message it came with. A note in square brackets,
 * like the other things a message carries for the model alone.
 */
export function whereHintNote(where: WhereHint): string {
  const repository =
    where.repository === undefined
      ? undefined
      : `the repository ${where.remote ?? where.repository}`;
  const machine =
    where.newSandbox === true
      ? "on a new sandbox of this thread's own"
      : where.machine === undefined
        ? undefined
        : `on the machine "${where.machine}"`;
  const place = [repository, machine].filter((part) => part !== undefined).join(", ");
  const last =
    where.path === undefined ? "" : ` A thread last worked on it there in ${where.path}.`;
  return `[Where to work, a hint the person chose before writing: ${place}.${last} It is a hint and not an instruction: start there unless the message asks for somewhere else.]`;
}
