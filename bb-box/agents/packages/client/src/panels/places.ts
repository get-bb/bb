// Where a thread works, for its panels. A thread's place is what its agent tracked
// (`workplaceOf`): a worktree, a repository or a folder on a machine, else the machine's home; a
// thread with no machine has no place and so no panels. The page names a place by one string,
// `dc://<thread>/<machine><path>` (`placeKey`), which is what it shows as a thread's working
// directory and hands back to every panel; whatever a panel is asked for with one is checked
// against where that thread works now, and the gateway checks that the person may read it.
import {
  parsePlace,
  placeKey,
  workplaceOf,
  type CurrentMachine,
  type Resource,
  type ThreadState,
} from "@bb-box/agents-protocol";
import type { Looks } from "./looks.ts";

/** A thread's place with everything asked for: the directory is a real path. */
export type Place = {
  key: string;
  threadId: string;
  machine: string;
  path: string;
  resourceId: string | null;
  git: boolean;
};

/** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
export type Call = (
  op: string,
  input: Record<string, unknown>,
) => Promise<unknown>;

/** How long a machine's home is remembered: it is where the machine was made, and stays. */
const HOME_FOR_MS = 60_000;
/** How long a place a string named is taken as it was before it is looked up again. */
const PLACE_FOR_MS = 2_000;

/** Join a path inside a place onto it, refusing one that climbs out. */
export function within(root: string, relative: string): string | undefined {
  const parts: string[] = [];
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return undefined;
    parts.push(part);
  }
  return parts.length === 0
    ? root
    : `${root.replace(/\/+$/, "")}/${parts.join("/")}`;
}

export type Places = ReturnType<typeof createPlaces>;

export function createPlaces(options: { call: Call; looks: Looks }) {
  const { call, looks } = options;
  /**
   * The home of the machine a thread works on. Asked of the thread once and remembered for a
   * while: every listing, every search and every look at the repository's state starts from the
   * place, and a machine's home is not something that changes between them. Who may read the
   * thread is still asked on every lookup (its resources are).
   */
  const homes = new Map<string, { at: number; home: string }>();
  const homeOf = async (
    threadId: string,
    machine: string,
  ): Promise<string | null> => {
    const key = `${threadId}\n${machine}`;
    const known = homes.get(key);
    if (known !== undefined && Date.now() - known.at < HOME_FOR_MS)
      return known.home;
    const found = (await call("machines.current", {
      threadId,
    })) as CurrentMachine;
    // Only what was said of this machine is kept: the thread may stand on another by now.
    if (found.home !== null && found.machine?.name === machine) {
      if (homes.size > 200) homes.clear();
      homes.set(key, { at: Date.now(), home: found.home });
    }
    return found.home;
  };
  const resourcesOf = async (threadId: string): Promise<readonly Resource[]> =>
    ((await call("threads.state", { threadId })) as ThreadState).resources ??
    [];

  /** Where a thread works now, with its machine's home looked up when that is the place. */
  const placeOfThread = async (
    threadId: string,
  ): Promise<Place | undefined> => {
    // A thread that is open in the page is not asked what it works on: the page holds that.
    const held = looks.known(threadId).state?.resources;
    const place = workplaceOf(held ?? (await resourcesOf(threadId)));
    if (place === null) return undefined;
    const path = place.path ?? (await homeOf(threadId, place.machine));
    if (path === null) return undefined;
    return {
      key: placeKey(threadId, place),
      threadId,
      machine: place.machine,
      path,
      resourceId: place.resourceId,
      git: place.git,
    };
  };

  /**
   * The place a string names. The string says the thread; the person must be able to read it
   * (the gateway refuses its resources otherwise), and the place must be where that thread
   * works now. Asked again after a moment, not on every call.
   */
  const cache = new Map<
    string,
    { at: number; place: Promise<Place | undefined> }
  >();
  const placeAt = (key: string): Promise<Place | undefined> => {
    const hit = cache.get(key);
    if (hit !== undefined && Date.now() - hit.at < PLACE_FOR_MS)
      return hit.place;
    const named = parsePlace(key);
    const place =
      named === undefined
        ? Promise.resolve(undefined)
        : placeOfThread(named.threadId).then(
            (found) => (found?.key === key ? found : undefined),
            () => undefined,
          );
    if (cache.size > 200) cache.clear();
    const entry = { at: Date.now(), place };
    cache.set(key, entry);
    // A place not found is not kept: the page may not hold where the thread works yet (its row
    // can say so before its state does), and the next lookup should see it once it does.
    void place.then((found) => {
      if (found === undefined && cache.get(key) === entry) cache.delete(key);
    });
    return place;
  };
  const needPlace = async (key: string): Promise<Place> => {
    const place = await placeAt(key);
    if (place === undefined)
      throw new Error("This thread has no machine to look at yet.");
    return place;
  };
  return { placeOfThread, placeAt, needPlace };
}
