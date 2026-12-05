// The repository a thread works in, for the page: its state (the branch, and what changed against
// the base) for the open thread's header, its details card and the Diff panel, and its diffs and
// files at a revision for the Diff panel. From the git plugin's operations (`git.status`,
// `git.diff`, `git.fileAt`) on the place's resource.
import {
  parsePlace,
  placeKey,
  type GitFileAt,
  type GitPatch,
  type GitStatus,
} from "@bb-box/agents-protocol";
import type { Looks, Why } from "./looks.ts";
import { filesOfPatch, hashOf, type PatchFile } from "./patch.ts";
import type { Call, Place, Places } from "./places.ts";

/** The state of the repository at a place, as the page shows it. */
export type RepositoryStatus = {
  /** Whether the place is a repository: a worktree or a repository git can look at. */
  repository: boolean;
  branch: string | null;
  /** The ref the branch is compared against. */
  base: string | null;
  /** The files that differ from the base, committed or not, with lines added and removed. */
  files: { path: string; added: number; removed: number }[];
  added: number;
  removed: number;
  /**
   * Why the place cannot be looked at now, in the backend's words, where its computer said it is
   * not this thread's to use (removed, or no longer shared): what was last seen stands beside it.
   */
  unavailable?: string;
};

/**
 * Who follows a place: the open thread (its header and details card), which looks when something
 * happened, or an open Diff panel, which also looks by the clock.
 */
export type Follower = "thread" | "panel";

/** What a diff is of: what is not committed, or everything since the base. */
export type DiffKind = "working-tree" | "branch-range";

/** A diff of a place, with the files it touches. */
export type RepositoryDiff = {
  kind: DiffKind;
  /** What the diff is against: `HEAD`, or the base. */
  baseRef: string | null;
  /** The branch, for everything since the base. */
  headRef: string | null;
  patch: string;
  /** A short name for the patch, the same for the same patch. */
  hash: string;
  truncated: boolean;
  files: PatchFile[];
};

export const NOT_REPOSITORY: RepositoryStatus = {
  repository: false,
  branch: null,
  base: null,
  files: [],
  added: 0,
  removed: 0,
};

/** How often an open Diff panel looks by the clock, for what nothing told it of. */
const PANEL_EVERY_MS = 10_000;
/** How long after something happened the look is: several things close together are one look. */
const SETTLE_MS = 250;
/**
 * How soon a place the page does not hold yet is looked for again, doubling each time up to the
 * last, and how many times: its thread's row can name it before the open thread's state does.
 */
const NOT_HELD_RETRY_MS = 1_000;
const NOT_HELD_RETRY_MAX_MS = 8_000;
const NOT_HELD_TRIES = 8;

/** The place is not where its thread works, as far as the page knows yet: a look not made. */
class PlaceNotHeld extends Error {
  constructor() {
    super("Where this thread works is not known here yet.");
    this.name = "PlaceNotHeld";
  }
}

const sentence = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
/** A look the backend refused as unavailable: the thread cannot use the computer now. */
const unavailableIn = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "Unavailable" || code === "unavailable"
    ? sentence(error)
    : undefined;
};
const same = (a: RepositoryStatus, b: RepositoryStatus) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Wait this long, or until the signal is aborted, whichever is first. */
const pause = (ms: number, ended: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (ended.aborted) return resolve();
    const over = () => {
      clearTimeout(timer);
      ended.removeEventListener("abort", over);
      resolve();
    };
    const timer = setTimeout(over, ms);
    ended.addEventListener("abort", over);
  });

export type Repository = ReturnType<typeof createRepository>;

export function createRepository(options: {
  call: Call;
  places: Places;
  looks: Looks;
}) {
  const { call, places, looks } = options;
  const gitStatus = (place: Place, wake: boolean) =>
    call("git.status", {
      threadId: place.threadId,
      resourceId: place.resourceId,
      ...(wake ? {} : { wake: false }),
    }) as Promise<GitStatus>;

  /** The state at a place. A look that is not a person's asking (`wake` false) starts no machine. */
  const statusOf = async (
    place: Place | undefined,
    wake = true,
  ): Promise<RepositoryStatus> => {
    // Not "no repository": what the thread's row says of it stands until the page holds it.
    if (place === undefined) throw new PlaceNotHeld();
    if (!place.git || place.resourceId === null) return NOT_REPOSITORY;
    const status = await gitStatus(place, wake);
    if (status.state.missing) return NOT_REPOSITORY;
    const files = status.files.map((file) => ({
      path: file.path,
      added: file.added ?? 0,
      removed: file.removed ?? 0,
    }));
    return {
      repository: true,
      branch: status.state.branch,
      base: status.state.base,
      files,
      added: files.reduce((sum, file) => sum + file.added, 0),
      removed: files.reduce((sum, file) => sum + file.removed, 0),
    };
  };

  /** What was last seen of the repository at each place, by any look. */
  const seen = new Map<string, RepositoryStatus>();
  const sawAt = (key: string, threadId: string, status: RepositoryStatus) => {
    const before = seen.get(key);
    if (before !== undefined && same(before, status)) return;
    if (seen.size > 2_000) seen.clear();
    seen.set(key, status);
    looks.tell(threadId, "seen");
  };

  /**
   * What is held of a place without asking anyone, for a first look that could not be made: what
   * a look last saw there, else what the thread's summary says of where it works (a repository
   * and its branch; the counts of changed files are not among a thread's facts).
   */
  const storedAt = (
    key: string,
    threadId: string,
  ): RepositoryStatus | undefined => {
    const last = seen.get(key);
    if (last !== undefined) return last;
    const place = looks.known(threadId).summary?.facts?.workplace;
    if (place === undefined || !place.git) return undefined;
    if (placeKey(threadId, place) !== key) return undefined;
    return { ...NOT_REPOSITORY, repository: true, branch: place.branch };
  };

  /** A thread nobody works in is not looked at: it is archived, or settled for this person. */
  const atRest = (threadId: string): boolean => {
    const summary = looks.known(threadId).summary;
    if (summary === undefined) return false;
    return (
      summary.archivedAt !== null ||
      summary.settledAt !== null ||
      (summary.viewer?.settledAt ?? null) !== null
    );
  };

  /** One look at a place for everyone who wants one at the same moment. */
  const looking = new Map<string, Promise<RepositoryStatus>>();
  const lookAt = (key: string, threadId: string): Promise<RepositoryStatus> => {
    const going = looking.get(key);
    if (going !== undefined) return going;
    const look = (async () => statusOf(await places.placeAt(key), false))();
    looking.set(key, look);
    const over = () => void (looking.get(key) === look && looking.delete(key));
    look.then((status) => (over(), sawAt(key, threadId, status)), over);
    return look;
  };

  /**
   * Follow the state of the repository at a place: `listener` is told it once, and then whenever
   * it is seen to have changed, until the returned function is called. Only a place with a path
   * can be a repository: a machine's home, and a string that names no place, are said once and
   * never looked at again (a thread that starts to work in a repository has another place, which
   * the page follows instead).
   *
   * The open thread looks once when it begins and then when something happened that may have
   * changed the repository (see `looks.ts`); an open Diff panel does the same and also looks by
   * the clock, since a process the agent left running can change files with no tool call. None
   * of these looks is a use of the machine: a sandbox that was stopped is not started to be
   * looked at, and one that runs is still stopped when its thread leaves it idle. A look that
   * fails says nothing new: what was last seen stands. After a look that found the machine
   * stopped nothing looks by the clock until something happens in the thread, and a thread that
   * is archived or settled is not looked at at all. Every follower of a place is told what any
   * look saw.
   */
  const follow = (
    key: string,
    follower: Follower,
    listener: (status: RepositoryStatus) => void,
  ): (() => void) => {
    const controller = new AbortController();
    const ended = controller.signal;
    const named = parsePlace(key);
    if (named === undefined || named.path === null) {
      queueMicrotask(() => ended.aborted || listener(NOT_REPOSITORY));
      return () => controller.abort();
    }
    const { threadId } = named;
    const told = new Set<Why | "time">();
    let wakeUp: (() => void) | undefined;
    const stopHeeding = looks.heed(threadId, (why) => {
      told.add(why);
      wakeUp?.();
    });
    /** Wait for something to be told, for this long at most, or for the follower to go. */
    const wait = (ms: number | undefined) =>
      new Promise<void>((resolve) => {
        if (ended.aborted || told.size > 0) return resolve();
        const timer =
          ms === undefined
            ? undefined
            : setTimeout(() => (told.add("time"), over()), ms);
        const over = () => {
          clearTimeout(timer);
          ended.removeEventListener("abort", over);
          wakeUp = undefined;
          resolve();
        };
        wakeUp = over;
        ended.addEventListener("abort", over);
      });
    void (async () => {
      let last: RepositoryStatus | undefined;
      /** The machine was found stopped: nothing looks by the clock until something happens. */
      let stopped = false;
      /**
       * Looks that found the place not held by the page yet, in a row: until it is, the follower
       * looks again on anything it is told and soon by the clock, a few times.
       */
      let notHeld = 0;
      for (let first = true; !ended.aborted; first = false) {
        const why = new Set(told);
        told.clear();
        let status: RepositoryStatus | undefined;
        const again = notHeld > 0 && notHeld <= NOT_HELD_TRIES && why.size > 0;
        if (
          (first || again || why.has("work") || why.has("time")) &&
          !atRest(threadId)
        ) {
          // Things that happen together (a tool call ends, the run rests) are one look.
          if (why.has("work")) {
            await pause(SETTLE_MS, ended);
            if (ended.aborted) return;
            told.delete("work");
            stopped = false;
          }
          let missing = false;
          let unavailable: string | undefined;
          status = await lookAt(key, threadId).catch((error) => {
            if (error instanceof PlaceNotHeld) missing = true;
            else if (/\bis stopped\b/.test(sentence(error))) stopped = true;
            else unavailable = unavailableIn(error);
            return undefined;
          });
          if (ended.aborted) return;
          notHeld = missing ? notHeld + 1 : 0;
          // Said beside what was last seen, which stands.
          if (unavailable !== undefined) {
            const { unavailable: _before, ...shown } =
              last ?? storedAt(key, threadId) ?? NOT_REPOSITORY;
            status = { ...shown, unavailable };
          }
        }
        // What another look on this place has just seen; what is held is only for a first look
        // that could not be made.
        if (first) status ??= storedAt(key, threadId) ?? NOT_REPOSITORY;
        else if (why.has("seen")) status ??= seen.get(key);
        if (
          status !== undefined &&
          (last === undefined || !same(status, last))
        ) {
          last = status;
          listener(status);
        }
        const byClock =
          follower === "panel" && !stopped && !atRest(threadId)
            ? PANEL_EVERY_MS
            : undefined;
        await wait(
          notHeld > 0 && notHeld <= NOT_HELD_TRIES
            ? Math.min(
                NOT_HELD_RETRY_MS * 2 ** (notHeld - 1),
                NOT_HELD_RETRY_MAX_MS,
                byClock ?? Infinity,
              )
            : byClock,
        );
      }
    })().finally(stopHeeding);
    return () => controller.abort();
  };

  const diffOf = async (
    place: Place,
    kind: DiffKind,
    refs: { base: string | null; branch: string | null },
    path?: string,
  ): Promise<RepositoryDiff> => {
    const { patch, truncated } = (await call("git.diff", {
      threadId: place.threadId,
      resourceId: place.resourceId,
      against: kind === "working-tree" ? "head" : "base",
      ...(path === undefined ? {} : { path }),
    })) as GitPatch;
    return {
      kind,
      baseRef: kind === "working-tree" ? "HEAD" : refs.base,
      // The panel's header reads "<branch> → <base>" for everything since the base.
      headRef: kind === "working-tree" ? null : refs.branch,
      patch,
      hash: hashOf(patch),
      truncated,
      files: filesOfPatch(patch),
    };
  };

  /**
   * The diffs of a place: what is not committed and everything since the base, or one of them
   * for one file. None for a place that is not a repository.
   */
  const diffs = async (
    key: string,
    file?: { path: string; kind: DiffKind },
  ): Promise<RepositoryDiff[]> => {
    const place = await places.placeAt(key);
    if (place === undefined || !place.git || place.resourceId === null)
      return [];
    const { state } = await gitStatus(place, true);
    const kinds: DiffKind[] =
      file === undefined ? ["working-tree", "branch-range"] : [file.kind];
    return Promise.all(
      kinds.map((kind) => diffOf(place, kind, state, file?.path)),
    );
  };

  /** A changed file's text before and after, for a diff of the given kind. */
  const contents = async (
    key: string,
    file: {
      kind: DiffKind;
      change: "new" | "deleted" | "changed";
      oldPath: string;
      newPath: string;
    },
  ): Promise<{ before: string; after: string }> => {
    const place = await places.needPlace(key);
    if (place.resourceId === null)
      throw new Error("This thread is not working in a git repository.");
    const at = (path: string, rev: string) =>
      (
        call("git.fileAt", {
          threadId: place.threadId,
          resourceId: place.resourceId,
          path,
          rev,
        }) as Promise<GitFileAt>
      ).then((found) => found.text ?? "");
    const [before, after] = await Promise.all([
      file.change === "new"
        ? ""
        : at(file.oldPath, file.kind === "working-tree" ? "head" : "base"),
      file.change === "deleted" ? "" : at(file.newPath, "worktree"),
    ]);
    return { before, after };
  };

  return { follow, diffs, contents };
}
