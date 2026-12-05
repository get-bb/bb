import { doc, OpError, type ServerApi, threads } from "@bb-box/agents-plugin";
import type { Resource, ThreadSummary } from "@bb-box/agents-protocol";
import { machines } from "../machines/contract.ts";
import { savedIn } from "../machines/saved.ts";
import { resources } from "../resources/contract.ts";
import {
  git,
  type IndexedWorktree,
  type ListedWorktree,
  NO_RULES,
  type WorktreeOutcome,
  type WorktreeReport,
  type WorktreeRules,
} from "./contract.ts";
import {
  parseRemoval,
  parseSurvey,
  removeScript,
  type Survey,
  surveyScript,
} from "./shell.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Looking at every worktree on a machine; measuring sizes takes longer. */
const SURVEY_MS = 120_000;
const SIZES_MS = 300_000;
const REMOVE_MS = 120_000;

/** One worktree's outcome as the index keeps it: with who made it, whom alone it is told to. */
type KeptOutcome = WorktreeOutcome & { createdBy: string | null };

type IndexState = {
  worktrees: IndexedWorktree[];
  rules: WorktreeRules;
  lastRun:
    | (Omit<WorktreeReport, "results"> & { results: KeptOutcome[] })
    | null;
  /** When the rules were last applied. */
  sweptAt: number;
  /**
   * A thread of each person's, by their id, the last one seen: what reaches a worktree of theirs
   * whose own thread is gone, for the sweep, which has no person to ask for their threads.
   */
  reach?: Record<string, string>;
};

const IndexDoc = doc<IndexState>("git.worktrees", () => ({
  worktrees: [],
  rules: { ...NO_RULES },
  lastRun: null,
  sweptAt: 0,
  reach: {},
}));

const same = (
  one: { machineId: string; path: string },
  other: { machineId: string; path: string },
) => one.machineId === other.machineId && one.path === other.path;

const anyRule = (rules: WorktreeRules) =>
  rules.threadDeleted ||
  rules.prMerged ||
  rules.archivedDays !== null ||
  rules.idleDays !== null ||
  rules.keepAtMost !== null;

/** What a thread is now: its summary, `gone` once deleted, or null where it could not be asked. */
type ThreadLook = ThreadSummary | "gone" | null;

const atWork = (look: ThreadLook) =>
  look !== null &&
  look !== "gone" &&
  (look.status === "working" || look.status === "waiting");

/**
 * The server's index of the worktrees threads made, which outlives the threads, and what is
 * done with it: each person's Worktrees page (the worktrees their threads made, listed and
 * removed) and the hourly sweep by the server's rules, which are its owner's. A worktree is only
 * ever reached through a thread of whoever made it, as them, the way that thread reaches its
 * machine: the machines a person may use decide, and nothing is run on a machine with no thread
 * behind it. Every removal is `removeScript`'s, which keeps anything with work in it. Kept in the
 * server's store alone.
 */
export function implementWorktreeIndex(bb: ServerApi): void {
  const store = bb.store;
  if (bb.realm !== "store" || store === null || store.person !== null) return;
  const index = store.doc(IndexDoc);

  /** As the plugin itself: a thread's state is the same whoever opened the page. */
  const asPlugin = <T>(work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) =>
      bb.background(() => work().then(resolve, reject)),
    );

  /**
   * The name thread `via` knows a computer by now, found by its id, which a rename leaves alone;
   * or why that thread cannot run anything there, which is said and not thrown away.
   */
  const reachOn = async (via: string, machineId: string, known: string) => {
    const machine = await asPlugin(() =>
      bb.call(machines.find, {
        threadId: via,
        computer: { id: machineId, name: known },
      }),
    ).catch((error: unknown) => {
      if (!(error instanceof OpError) || error.code !== "unavailable")
        throw error;
      throw new Error(
        `whoever made it can no longer use "${known}": it was removed, or is no longer shared with them`,
      );
    });
    if (machine.readOnly) {
      throw new Error(
        `"${machine.name}" is read-only, so nothing on it is looked at or removed`,
      );
    }
    return machine.name;
  };
  /** A command on a computer, by its name now, run by thread `via` as whoever made it. */
  const run = (
    via: string,
    machine: string,
    command: string,
    timeoutMs: number,
  ) =>
    asPlugin(() =>
      bb.call(machines.exec, {
        threadId: via,
        machine,
        command,
        cwd: "/",
        timeoutMs,
      }),
    );

  const lookAt = async (threadId: string): Promise<ThreadLook> => {
    try {
      return await asPlugin(() => bb.call(threads.get, { threadId }));
    } catch (error) {
      return error instanceof OpError && error.code === "not_found"
        ? "gone"
        : null;
    }
  };
  const lookAtAll = async (entries: readonly IndexedWorktree[]) => {
    const ids = new Set(
      entries.flatMap((one) => (one.threadId === null ? [] : [one.threadId])),
    );
    const looks = new Map<string, ThreadLook>();
    await Promise.all(
      [...ids].map(async (id) => looks.set(id, await lookAt(id))),
    );
    return looks;
  };

  /** Who made a worktree: as the index says, else as its thread does. */
  const creatorOf = (
    entry: IndexedWorktree,
    looks: Map<string, ThreadLook>,
  ) => {
    if (entry.createdBy != null) return entry.createdBy;
    const look =
      entry.threadId === null ? null : (looks.get(entry.threadId) ?? null);
    return look === null || look === "gone" ? null : look.createdBy;
  };
  /**
   * The worktrees the caller made, what their threads are now, and any thread of theirs to reach
   * one through whose own thread is gone. Asked as the caller.
   */
  const madeBy = async (
    user: string | null,
    worktrees: readonly IndexedWorktree[],
  ) => {
    const spares = new Map<string, string>();
    if (user === null)
      return { mine: [], looks: new Map<string, ThreadLook>(), spares };
    // Only theirs, and those the index does not know the maker of yet, have threads to look at.
    const maybe = worktrees.filter(
      (one) => one.createdBy == null || one.createdBy === user,
    );
    const looks = await lookAtAll(maybe);
    const spare = await bb
      .call(threads.list, {})
      .then(
        ({ threads: listed }) =>
          listed.find((one) => one.createdBy === user)?.id,
      )
      .catch(() => undefined);
    if (spare !== undefined) {
      spares.set(user, spare);
      await index.update((state) => {
        state.reach = { ...state.reach, [user]: spare };
      });
    }
    return {
      mine: maybe.filter((one) => creatorOf(one, looks) === user),
      looks,
      spares,
    };
  };

  /**
   * The thread to reach a worktree through: its own, else another thread of its maker's, one
   * that made a worktree or one in `spares`. Null where they have none.
   */
  const throughOf = (
    entry: IndexedWorktree,
    looks: Map<string, ThreadLook>,
    spares: Map<string, string>,
  ): string | null => {
    const own =
      entry.threadId === null ? null : (looks.get(entry.threadId) ?? null);
    if (own !== null && own !== "gone") return entry.threadId;
    const creator = creatorOf(entry, looks);
    if (creator === null) return null;
    for (const [id, look] of looks) {
      if (look !== null && look !== "gone" && look.createdBy === creator)
        return id;
    }
    return spares.get(creator) ?? null;
  };
  const NO_WAY = "no thread of whoever made it is left to reach it through";

  /** Worktrees by the thread to reach them through and the machine they are on. */
  type Group = {
    via: string;
    machineId: string;
    machine: string;
    given: IndexedWorktree[];
  };
  const groupsOf = (
    entries: readonly IndexedWorktree[],
    looks: Map<string, ThreadLook>,
    spares = new Map<string, string>(),
  ) => {
    const groups = new Map<string, Group>();
    const stranded: IndexedWorktree[] = [];
    for (const entry of entries) {
      const via = throughOf(entry, looks, spares);
      if (via === null) {
        stranded.push(entry);
        continue;
      }
      const key = `${via}\n${entry.machineId}`;
      const at = groups.get(key) ?? {
        via,
        machineId: entry.machineId,
        machine: entry.machine,
        given: [],
      };
      at.given.push(entry);
      groups.set(key, at);
    }
    return { groups: [...groups.values()], stranded };
  };

  /** The thread's resources, where it can be asked: its worktree and pull request resources. */
  const listOf = (threadId: string): Promise<Resource[]> =>
    asPlugin(() => bb.call(resources.list, { threadId }))
      .then((listed) => listed.resources)
      .catch(() => []);

  /** The pull request of a worktree's branch, as its thread last saw it. */
  const pullRequestOf = (
    listed: Resource[],
    branch: string | null,
  ): IndexedWorktree["pr"] => {
    if (branch === null) return undefined;
    for (const resource of listed) {
      if (resource.kind !== "pull-request") continue;
      const state = resource.state as { head?: string; state?: string } | null;
      const data = resource.data as { url?: string; number?: number } | null;
      if (
        state?.head !== branch ||
        data?.url === undefined ||
        data.number === undefined
      )
        continue;
      if (
        state.state !== "open" &&
        state.state !== "closed" &&
        state.state !== "merged"
      )
        continue;
      return { url: data.url, number: data.number, state: state.state };
    }
    return undefined;
  };

  /**
   * Look at worktrees machine by machine; a machine that cannot be asked says why. `names` is
   * what each computer that answered is called now.
   */
  const survey = async (groups: readonly Group[], sizes: boolean) => {
    const found = new Map<string, Survey[]>();
    const unreachable = new Map<string, string>();
    const names = new Map<string, string>();
    await Promise.all(
      groups.map(async ({ via, machineId, machine, given }) => {
        try {
          const name = await reachOn(via, machineId, machine);
          names.set(machineId, name);
          const outcome = await run(
            via,
            name,
            surveyScript(given, { sizes }),
            sizes ? SIZES_MS : SURVEY_MS,
          );
          if (outcome.timedOut) throw new Error("it took too long");
          found.set(machineId, [
            ...(found.get(machineId) ?? []),
            ...parseSurvey(outcome.output),
          ]);
        } catch (error) {
          unreachable.set(
            machineId,
            error instanceof Error ? error.message : String(error),
          );
        }
      }),
    );
    return { found, unreachable, names };
  };

  /** Take a removed worktree off its thread's list, and step the thread out of it. */
  const untrack = async (entry: IndexedWorktree, look: ThreadLook) => {
    if (entry.threadId === null || look === "gone") return;
    const threadId = entry.threadId;
    try {
      for (const resource of await listOf(threadId)) {
        const data = resource.data as {
          machine?: string;
          path?: string;
        } | null;
        if (resource.kind !== "worktree" || data?.path !== entry.path) continue;
        await asPlugin(() =>
          bb.call(resources.untrack, { threadId, resourceId: resource.id }),
        );
      }
      const current = await asPlugin(() =>
        bb.call(machines.current, { threadId }),
      );
      if (
        current.machine?.id === entry.machineId &&
        current.cwd?.startsWith(entry.path)
      ) {
        const machine = current.machine.name;
        await asPlugin(() =>
          bb.call(machines.setCurrent, { threadId, machine }),
        );
      }
    } catch (error) {
      bb.log.warn("git: a removed worktree stayed on its thread's list", {
        reason: String(error),
      });
    }
  };

  /**
   * Remove worktrees of the index, each through a thread of whoever made it and only where
   * nothing would be lost, and forget those that went. `why` is the rule that chose each.
   */
  const remove = async (
    chosen: { entry: IndexedWorktree; why?: string }[],
    looks: Map<string, ThreadLook>,
    spares = new Map<string, string>(),
  ): Promise<KeptOutcome[]> => {
    const results: KeptOutcome[] = [];
    const told = (
      entry: IndexedWorktree,
      outcome: WorktreeOutcome["outcome"],
      reason: string,
      bytes?: number,
      machine = entry.machine,
    ) =>
      results.push({
        machineId: entry.machineId,
        machine,
        path: entry.path,
        branch: entry.branch,
        outcome,
        reason,
        ...(bytes === undefined ? {} : { bytes }),
        createdBy: creatorOf(entry, looks),
      });
    const whyOf = new Map(chosen.map(({ entry, why }) => [entry, why ?? ""]));
    const { groups, stranded } = groupsOf(
      chosen.map(({ entry }) => entry),
      looks,
      spares,
    );
    for (const entry of stranded) told(entry, "failed", NO_WAY);
    await Promise.all(
      groups.map(async ({ via, machineId, machine, given }) => {
        let name: string;
        try {
          name = await reachOn(via, machineId, machine);
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          for (const entry of given) told(entry, "failed", why);
          return;
        }
        for (const entry of given) {
          const look =
            entry.threadId === null
              ? null
              : (looks.get(entry.threadId) ?? null);
          if (atWork(look)) {
            told(entry, "kept", "its thread is at work", undefined, name);
            continue;
          }
          try {
            const outcome = await run(
              via,
              name,
              removeScript(entry, true),
              REMOVE_MS,
            );
            const removal = outcome.timedOut
              ? {
                  outcome: "failed" as const,
                  reason: "it took too long",
                  branchKept: true,
                }
              : parseRemoval(outcome.output);
            const removed = removal.outcome === "removed";
            told(
              entry,
              removal.outcome,
              removed ? whyOf.get(entry)! : removal.reason,
              removal.bytes,
              name,
            );
            if (removed) await untrack(entry, look);
          } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            told(entry, "failed", why, undefined, name);
          }
        }
      }),
    );
    const gone = results.filter((one) => one.outcome === "removed");
    if (gone.length > 0) {
      await index.update((state) => {
        state.worktrees = state.worktrees.filter(
          (one) => !gone.some((it) => same(it, one)),
        );
      });
    }
    return results;
  };

  /** An outcome as a person is told it, without whose it is. */
  const bare = ({ createdBy, ...outcome }: KeptOutcome): WorktreeOutcome => {
    void createdBy;
    return outcome;
  };
  /** A report as `user` is told it: their own worktrees' outcomes alone. */
  const toldTo = (
    report: IndexState["lastRun"],
    user: string | null,
  ): WorktreeReport | null =>
    report === null
      ? null
      : {
          ...report,
          results: report.results
            .filter((one) => one.createdBy !== null && one.createdBy === user)
            .map(bare),
        };

  bb.implement(git.noteWorktree, async ({ worktree }) => {
    await index.update((state) => {
      const at = state.worktrees.findIndex((one) => same(one, worktree));
      const before = at < 0 ? undefined : state.worktrees[at]!;
      const next: IndexedWorktree = {
        ...worktree,
        createdAt: before?.createdAt ?? worktree.createdAt,
        threadId: worktree.threadId ?? before?.threadId ?? null,
        createdBy: worktree.createdBy ?? before?.createdBy ?? null,
        ...(before?.pr === undefined ? {} : { pr: before.pr }),
        ...(worktree.pr === undefined ? {} : { pr: worktree.pr }),
      };
      if (at < 0) state.worktrees.push(next);
      else state.worktrees[at] = next;
      if (next.createdBy != null && next.threadId !== null) {
        state.reach = { ...state.reach, [next.createdBy]: next.threadId };
      }
    });
    return { ok: true as const };
  });

  bb.implement(git.forgetWorktree, async ({ threadId, worktree, tracked }) => {
    const now = bb.now();
    await index.update((state) => {
      if (worktree !== undefined) {
        // The same path on another computer is another worktree.
        state.worktrees = state.worktrees.filter(
          (one) => one.threadId !== threadId || !same(one, worktree),
        );
        return;
      }
      const onList = (one: IndexedWorktree) =>
        tracked!.some(
          (listed) =>
            listed.path === one.path &&
            savedIn([{ id: one.machineId, name: one.machine }], {
              id: listed.machineId,
              name: listed.machine,
            }) !== undefined,
        );
      for (const one of state.worktrees) {
        if (one.threadId !== threadId) continue;
        one.threadGoneAt ??= now;
        // Taken off the list before its thread went: a person keeping it.
        if (tracked !== undefined && !onList(one)) one.kept = true;
      }
    });
    return { ok: true as const };
  });

  bb.implement(git.setWorktreeRules, async ({ rules }) => {
    await index.update((state) => {
      state.rules = { ...rules };
    });
    return rules;
  });

  bb.implement(git.listWorktrees, async ({ sizes }, { caller }) => {
    const state = await index.get();
    const { mine, looks, spares } = await madeBy(caller.user, state.worktrees);
    const { groups, stranded } = groupsOf(mine, looks, spares);
    const { found, unreachable, names } = await survey(groups, sizes === true);
    const seenOf = (entry: IndexedWorktree) =>
      found.get(entry.machineId)?.find((one) => one.path === entry.path);

    // What the machines said goes back into the index: worktrees whose directory is gone are
    // forgotten, and each one's maker and pull request are written down.
    const prs = new Map<string, Resource[]>();
    await Promise.all(
      [...looks].map(async ([threadId, look]) => {
        if (look !== null && look !== "gone")
          prs.set(threadId, await listOf(threadId));
      }),
    );
    const now = bb.now();
    await index.update((next) => {
      for (const entry of mine) {
        const at = next.worktrees.findIndex((one) => same(one, entry));
        if (at < 0) continue;
        if (seenOf(entry)?.missing === true) {
          next.worktrees.splice(at, 1);
          continue;
        }
        const look = entry.threadId === null ? null : looks.get(entry.threadId);
        const pr =
          entry.threadId === null
            ? undefined
            : pullRequestOf(prs.get(entry.threadId) ?? [], entry.branch);
        const updated: IndexedWorktree = {
          ...next.worktrees[at]!,
          // A computer renamed since is shown by its name now.
          machine: names.get(entry.machineId) ?? next.worktrees[at]!.machine,
          createdBy: caller.user,
          ...(pr === undefined ? {} : { pr }),
        };
        if (look === "gone") updated.threadGoneAt ??= now;
        next.worktrees[at] = updated;
      }
    });
    const after = await index.get();
    const worktrees: ListedWorktree[] = mine.flatMap(
      (entry): ListedWorktree[] => {
        const seen = seenOf(entry);
        if (seen?.missing === true) return [];
        const kept = after.worktrees.find((one) => same(one, entry)) ?? entry;
        const look =
          kept.threadId === null ? null : (looks.get(kept.threadId) ?? null);
        const thread =
          look === null || look === "gone"
            ? null
            : {
                id: look.id,
                title: look.title,
                status: look.status,
                archivedAt: look.archivedAt,
                settledAt: look.settledAt,
                updatedAt: look.updatedAt,
              };
        // What could not be looked at now is still shown, as the index last knew it.
        if (seen === undefined) {
          return [
            {
              ...kept,
              thread,
              missing: false,
              dirty: 0,
              ahead: null,
              size: null,
              lastActivity: null,
              inUse: false,
            },
          ];
        }
        const times = [
          seen.lastActivity === null ? null : seen.lastActivity * 1000,
          thread?.updatedAt ?? null,
        ].filter((one): one is number => one !== null);
        return [
          {
            ...kept,
            thread,
            missing: false,
            dirty: seen.dirty,
            ahead: seen.ahead,
            size: seen.size,
            lastActivity: times.length === 0 ? null : Math.max(...times),
            inUse: seen.inUse,
          },
        ];
      },
    );
    const shown = new Map(
      after.worktrees.map((one) => [one.machineId, one.machine]),
    );
    // Each computer once: why it could not be asked, or else that nothing is left to ask it by.
    const why = new Map(unreachable);
    for (const { machineId } of stranded)
      if (!why.has(machineId)) why.set(machineId, NO_WAY);
    return {
      worktrees,
      unreachable: [...why].map(([machineId, reason]) => ({
        machineId,
        machine: shown.get(machineId) ?? machineId,
        reason,
      })),
      // The rules, and how they last ran, are the owner's.
      ...(caller.role === "owner"
        ? { rules: after.rules, lastRun: toldTo(after.lastRun, caller.user) }
        : {}),
    };
  });

  bb.implement(git.removeWorktrees, async ({ worktrees }, { caller }) => {
    const state = await index.get();
    const { mine, looks, spares } = await madeBy(caller.user, state.worktrees);
    const chosen: { entry: IndexedWorktree }[] = [];
    const unknown: WorktreeOutcome[] = [];
    for (const wanted of worktrees) {
      const entry = mine.find((one) => same(one, wanted));
      // Only what the caller's threads made: anything else is nothing this removes.
      if (entry === undefined) {
        unknown.push({
          ...wanted,
          machine: wanted.machineId,
          branch: null,
          outcome: "failed",
          reason: "not a known worktree",
        });
      } else chosen.push({ entry });
    }
    const removed = await remove(chosen, looks, spares);
    return {
      results: [...unknown, ...removed.map(bare)],
    };
  });

  /** Apply the rules: what is due goes, where nothing would be lost. */
  const sweep = async (
    by: WorktreeReport["by"],
  ): Promise<IndexState["lastRun"]> => {
    const state = await index.get();
    const { rules } = state;
    const now = bb.now();
    // Only what a thread made and nobody chose to keep.
    const candidates = state.worktrees.filter(
      (one) => one.threadId !== null && one.kept !== true,
    );
    const looks = await lookAtAll(candidates);
    const spares = new Map<string, string>();
    await Promise.all(
      Object.entries(state.reach ?? {}).map(async ([user, id]) => {
        const look = looks.get(id) ?? (await lookAt(id));
        if (look !== null && look !== "gone") spares.set(user, id);
      }),
    );
    const due = new Map<IndexedWorktree, string>();
    const rest: IndexedWorktree[] = [];
    for (const entry of candidates) {
      const look = looks.get(entry.threadId!) ?? null;
      if (look === null || atWork(look)) continue;
      if (look === "gone") {
        if (rules.threadDeleted) due.set(entry, "thread deleted");
        else rest.push(entry);
        continue;
      }
      const put = look.archivedAt ?? look.settledAt;
      if (
        rules.archivedDays !== null &&
        put !== null &&
        now - put >= rules.archivedDays * DAY
      ) {
        due.set(entry, look.archivedAt !== null ? "archived" : "settled");
        continue;
      }
      rest.push(entry);
    }
    if (rules.prMerged) {
      await Promise.all(
        rest.map(async (entry) => {
          const look = looks.get(entry.threadId!);
          const listed = look === "gone" ? [] : await listOf(entry.threadId!);
          const pr = pullRequestOf(listed, entry.branch) ?? entry.pr;
          if (pr?.state === "merged") due.set(entry, "pull request merged");
        }),
      );
    }
    if (rules.idleDays !== null || rules.keepAtMost !== null) {
      const left = rest.filter((entry) => !due.has(entry));
      const { found } = await survey(
        groupsOf(left, looks, spares).groups,
        false,
      );
      const active = new Map<IndexedWorktree, number>();
      for (const entry of left) {
        const seen = found
          .get(entry.machineId)
          ?.find((one) => one.path === entry.path);
        if (seen === undefined || seen.missing) continue;
        const look = looks.get(entry.threadId!);
        const times = [
          seen.lastActivity === null ? 0 : seen.lastActivity * 1000,
          look !== null && look !== "gone" && look !== undefined
            ? look.updatedAt
            : 0,
          entry.createdAt,
        ];
        active.set(entry, Math.max(...times));
      }
      if (rules.idleDays !== null) {
        for (const [entry, at] of active) {
          if (now - at >= rules.idleDays * DAY)
            due.set(entry, `idle ${rules.idleDays} days`);
        }
      }
      if (rules.keepAtMost !== null) {
        const perMachine = new Map<string, IndexedWorktree[]>();
        for (const entry of active.keys()) {
          if (due.has(entry)) continue;
          perMachine.set(entry.machineId, [
            ...(perMachine.get(entry.machineId) ?? []),
            entry,
          ]);
        }
        for (const [machineId, list] of perMachine) {
          // Every worktree on the machine counts towards the cap; the least used go first.
          const total = state.worktrees.filter(
            (one) => one.machineId === machineId,
          ).length;
          const going = [...due.keys()].filter(
            (one) => one.machineId === machineId,
          ).length;
          let over = total - going - rules.keepAtMost;
          for (const entry of list.sort(
            (a, b) => active.get(a)! - active.get(b)!,
          )) {
            if (over <= 0) break;
            due.set(entry, "over the cap");
            over--;
          }
        }
      }
    }
    const results = await remove(
      [...due].map(([entry, why]) => ({ entry, why })),
      looks,
      spares,
    );
    const report = { at: now, by, results };
    await index.update((next) => {
      next.lastRun = report;
      next.sweptAt = now;
    });
    if (results.length > 0) {
      bb.log.info("git: worktrees swept", {
        removed: results.filter((one) => one.outcome === "removed").length,
        kept: results.filter((one) => one.outcome !== "removed").length,
      });
    }
    return report;
  };

  // One sweep at a time. A person who asks is never answered by one that began before they
  // asked, which may not have seen what they just changed: they wait for it to end, then their
  // own runs, shared by everyone who asked meanwhile.
  let sweeping: Promise<IndexState["lastRun"]> | null = null;
  let asked: Promise<IndexState["lastRun"]> | null = null;
  const start = (by: WorktreeReport["by"]) =>
    (sweeping = sweep(by).finally(() => {
      sweeping = null;
    }));
  const sweepNow = () => {
    if (asked !== null) return asked;
    if (sweeping === null) return start("now");
    asked = sweeping
      .catch(() => undefined)
      .then(() => {
        asked = null;
        return start("now");
      });
    return asked;
  };

  bb.implement(git.sweepWorktrees, async (_input, { caller }) =>
    toldTo(await sweepNow(), caller.user)!,
  );

  bb.wake({
    tick: async () => {
      const state = await index.get();
      if (!anyRule(state.rules) || bb.now() < state.sweptAt + HOUR) return;
      await (asked ?? sweeping ?? start("sweep")).catch((error) =>
        bb.log.warn("git: the worktree sweep failed", {
          reason: String(error),
        }),
      );
    },
    next: async () => {
      const state = await index.get();
      return anyRule(state.rules)
        ? Math.max(state.sweptAt + HOUR, bb.now())
        : null;
    },
  });
}
