// A "where" for a new thread: the computer and the folder a person picked before writing, and
// the project. The computer is the person's, by its id: the thread is put on it, in the folder,
// before its first message runs (the machines plugin). The repository binds nothing: it is put
// in front of the model with the message, as one sentence, and shown under it.

export type WhereHint = {
  /** The repository, by the name a thread's row shows it under. */
  repository?: string;
  /** `owner/name`, as the repository's remote names it. */
  remote?: string;
  /** The computer, by its id (`machines.list`): the thread works on it. */
  machineId?: string;
  /** The computer's name, for showing: the one it had when the message was sent. */
  machine?: string;
  /** A folder on the computer: where the thread starts, or where the repository was. */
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
 * it says nothing: neither a repository nor a computer.
 */
export function whereHintOf(value: unknown): WhereHint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const given = value as Record<string, unknown>;
  const repository = line(given.repository, 100);
  const remote = line(given.remote, 200);
  const machineId = line(given.machineId, 200);
  const machine = line(given.machine, 100);
  const path = line(given.path, 400);
  const on = machineId !== undefined || machine !== undefined;
  if (repository === undefined && !on) return undefined;
  return {
    ...(repository === undefined ? {} : { repository }),
    ...(repository === undefined || remote === undefined ? {} : { remote }),
    ...(machineId === undefined ? {} : { machineId }),
    ...(machine === undefined ? {} : { machine }),
    // A path is a folder on the computer: it says nothing without one.
    ...(!on || path === undefined ? {} : { path }),
  };
}

/** The hint in a few words, as it is shown: "storefront-web on studio". */
export function whereHintLabel(where: WhereHint): string {
  const on = where.machine ?? where.machineId;
  if (where.repository === undefined) return on ?? "";
  return on === undefined ? where.repository : `${where.repository} on ${on}`;
}

/**
 * The hint as the model is told it, with the message it came with. A note in square brackets,
 * like the other things a message carries for the model alone.
 */
export function whereHintNote(where: WhereHint): string {
  const named = where.machine ?? where.machineId;
  const on =
    named === undefined
      ? ""
      : where.machineId !== undefined
        ? ` This thread is on the computer "${named}" now${where.path === undefined ? "" : `, in ${where.path}`}: the person picked it.`
        : ` The person would have it work on the machine "${named}".`;
  const repository =
    where.repository === undefined
      ? ""
      : ` They would have it work on the repository ${where.remote ?? where.repository}${
          where.path === undefined || where.machineId !== undefined
            ? ""
            : `; a thread last worked on it there in ${where.path}`
        }.`;
  return `[Where to work, chosen before writing:${on}${repository} Start there unless the message asks for somewhere else.]`;
}
