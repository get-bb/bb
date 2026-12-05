// agents: where a thread works, read from the one string the web app keeps for it.
// Agents' server writes a thread's `worktreePath` as `dc://<thread>/<machine>/<path>`, the
// machine by name and the path absolute, or `/~` for the machine's home
// (@bb-box/agents-protocol's `placeKey` says so). The page hands the string to its panels;
// here it is only read, for the machine's name and the folder's.

export type AgentsPlace = {
  /** The machine, by name: a sandbox's or a computer's. */
  readonly machine: string;
  /** The directory, from the machine's root. Null: the machine's home. */
  readonly path: string | null;
  /** The directory's own name, which is a repository's where it is one. Null for the home. */
  readonly folder: string | null;
};

const SCHEME = "dc://";
const HOME = "/~";

/** The place a `worktreePath` names, or null for a string that is not one of Agents'. */
export function parseAgentsPlace(
  worktreePath: string | null | undefined,
): AgentsPlace | null {
  if (typeof worktreePath !== "string" || !worktreePath.startsWith(SCHEME))
    return null;
  const [, machine, ...rest] = worktreePath.slice(SCHEME.length).split("/");
  if (!machine || rest.length === 0) return null;
  let name: string;
  try {
    name = decodeURIComponent(machine);
  } catch {
    return null;
  }
  const path = `/${rest.join("/")}`.replace(/(.)\/+$/u, "$1");
  if (path === HOME) return { machine: name, path: null, folder: null };
  const folder =
    path
      .split("/")
      .filter((part) => part.length > 0)
      .at(-1) ?? null;
  return { machine: name, path, folder };
}
