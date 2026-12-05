// Where a thread works: the worktree, repository or folder its agent tracked last, on a
// machine. A thread with a machine and nothing tracked works in that machine's home; a thread
// with no machine works nowhere. Pure, from the thread's resources, so a list and a thread's
// own page say the same place.
import type { Resource } from "./thread.ts";

/** The kinds of resource that are a directory a thread works in, on a machine. */
const PLACE_KINDS = new Set(["worktree", "repository", "folder"]);
const GIT_KINDS = new Set(["worktree", "repository"]);

export type Workplace = {
  machine: string;
  /** The directory, from the machine's root. Null: the machine's home. */
  path: string | null;
  /** The resource it is, when it is a tracked one. */
  resourceId: string | null;
  /** Whether git knows it: a worktree or a repository. */
  git: boolean;
  branch: string | null;
  /**
   * The repository's name, where git knows the place: as git says it (the git plugin's
   * state), and until git has been asked, the name of the directory the clone is in. Absent
   * in what was written down before there was one.
   */
  repository?: string | null;
  /** `owner/name` as the repository's remote names it, where git has said so. */
  remote?: string | null;
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
const folder = (path: string): string | null =>
  text(path.split("/").filter(Boolean).at(-1));

/** The place a thread works, from its resources. Null when it has no machine. */
export function workplaceOf(resources: readonly Resource[]): Workplace | null {
  let place: Workplace | null = null;
  let latest = -1;
  let machine: string | null = null;
  for (const resource of resources) {
    const data = record(resource.data);
    if (resource.kind === "machine") machine = text(data.machine) ?? machine;
    if (!PLACE_KINDS.has(resource.kind)) continue;
    const on = text(data.machine);
    const path = text(data.path);
    const state = record(resource.state);
    if (on === null || path === null || state.missing === true) continue;
    if (resource.addedAt < latest) continue;
    latest = resource.addedAt;
    place = {
      machine: on,
      path,
      resourceId: resource.id,
      git: GIT_KINDS.has(resource.kind),
      branch: text(state.branch) ?? text(data.branch),
      // A worktree's own directory is named after its branch; its clone's is the repository's.
      repository: GIT_KINDS.has(resource.kind)
        ? (text(state.repository) ?? folder(text(data.repository) ?? path))
        : null,
      ...(GIT_KINDS.has(resource.kind) && text(state.remote) !== null
        ? { remote: text(state.remote) }
        : {}),
    };
  }
  if (place !== null) return place;
  return machine === null
    ? null
    : {
        machine,
        path: null,
        resourceId: null,
        git: false,
        branch: null,
        repository: null,
      };
}

// A thread's place as one string: `dc://<thread>/<machine><path>`, the path absolute, or `/~`
// for the machine's home. The web app keeps it as a thread's working directory and sends
// it back to its panels (@bb-box/agents-client's `panels/places.ts`); a reply's picture is named by one too.
const SCHEME = "dc://";
/** The home of a machine, as a place is written before the path is known. */
const HOME = "/~";

/** A thread's place as the one string the client keeps and sends back. */
export const placeKey = (
  threadId: string,
  place: Pick<Workplace, "machine" | "path">,
): string =>
  `${SCHEME}${encodeURIComponent(threadId)}/${encodeURIComponent(place.machine)}${place.path ?? HOME}`;

/** A place string taken apart again. Undefined for a string that is not one. */
export function parsePlace(
  key: string,
): { threadId: string; machine: string; path: string | null } | undefined {
  if (!key.startsWith(SCHEME)) return undefined;
  const [thread, machine, ...rest] = key.slice(SCHEME.length).split("/");
  if (!thread || !machine || rest.length === 0) return undefined;
  const path = `/${rest.join("/")}`;
  try {
    return {
      threadId: decodeURIComponent(thread),
      machine: decodeURIComponent(machine),
      path: path === HOME ? null : path.replace(/(.)\/+$/, "$1"),
    };
  } catch {
    return undefined;
  }
}
