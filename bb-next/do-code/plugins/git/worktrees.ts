import { doc, OpError, type ServerApi, threads } from "@do-code/plugin";
import type { Resource, ThreadSummary } from "@do-code/protocol";
import { machines } from "../machines/contract.ts";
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
import { parseRemoval, parseSurvey, removeScript, type Survey, surveyScript } from "./shell.ts";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Looking at every worktree on a machine; measuring sizes takes longer. */
const SURVEY_MS = 120_000;
const SIZES_MS = 300_000;
const REMOVE_MS = 120_000;

type IndexState = {
  worktrees: IndexedWorktree[];
  rules: WorktreeRules;
  lastRun: WorktreeReport | null;
  /** When the rules were last applied. */
  sweptAt: number;
};

const IndexDoc = doc<IndexState>("git.worktrees", () => ({
  worktrees: [],
  rules: { ...NO_RULES },
  lastRun: null,
  sweptAt: 0,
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
  look !== null && look !== "gone" && (look.status === "working" || look.status === "waiting");

/**
 * The workspace's index of the worktrees its threads made, which outlives the threads, and what
 * is done with it: the Worktrees page's list and removals, and the hourly sweep by the
 * workspace's rules. Every removal is `removeScript`'s, which keeps anything with work in it.
 */
export function implementWorktreeIndex(bb: ServerApi): void {
  const workspace = bb.workspace;
  if (bb.realm !== "workspace" || workspace === null) return;
  const index = workspace.doc(IndexDoc);
  const workspaceId = workspace.id;

  /** As the plugin itself: a thread's state is the same whoever opened the page. */
  const asPlugin = <T>(work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => bb.background(() => work().then(resolve, reject)));

  const run = (machineId: string, command: string, timeoutMs: number) =>
    asPlugin(() => bb.call(machines.run, { workspaceId, machineId, command, cwd: "/", timeoutMs }));

  const lookAt = async (threadId: string): Promise<ThreadLook> => {
    try {
      return await asPlugin(() => bb.call(threads.get, { threadId }));
    } catch (error) {
      return error instanceof OpError && error.code === "not_found" ? "gone" : null;
    }
  };
  const lookAtAll = async (ids: Iterable<string>) => {
    const looks = new Map<string, ThreadLook>();
    await Promise.all([...new Set(ids)].map(async (id) => looks.set(id, await lookAt(id))));
    return looks;
  };

  /** The thread's resources, where it can be asked: its worktree and pull request resources. */
  const listOf = (threadId: string): Promise<Resource[]> =>
    asPlugin(() => bb.call(resources.list, { threadId }))
      .then((listed) => listed.resources)
      .catch(() => []);

  /** The pull request of a worktree's branch, as its thread last saw it. */
  const pullRequestOf = (listed: Resource[], branch: string | null): IndexedWorktree["pr"] => {
    if (branch === null) return undefined;
    for (const resource of listed) {
      if (resource.kind !== "pull-request") continue;
      const state = resource.state as { head?: string; state?: string } | null;
      const data = resource.data as { url?: string; number?: number } | null;
      if (state?.head !== branch || data?.url === undefined || data.number === undefined) continue;
      if (state.state !== "open" && state.state !== "closed" && state.state !== "merged") continue;
      return { url: data.url, number: data.number, state: state.state };
    }
    return undefined;
  };

  /** Look at worktrees machine by machine; a machine that cannot be asked says why. */
  const survey = async (
    byMachine: Map<string, { given: IndexedWorktree[]; discover: boolean }>,
    sizes: boolean,
  ) => {
    const found = new Map<string, Survey[]>();
    const unreachable = new Map<string, string>();
    /** Machines that no longer exist: what the index says of them is forgotten. */
    const gone = new Set<string>();
    await Promise.all(
      [...byMachine].map(async ([machineId, { given, discover }]) => {
        try {
          const outcome = await run(
            machineId,
            surveyScript(given, { discover, sizes }),
            sizes ? SIZES_MS : SURVEY_MS,
          );
          if (outcome.timedOut) throw new Error("it took too long");
          found.set(machineId, parseSurvey(outcome.output));
        } catch (error) {
          if (error instanceof OpError && error.code === "not_found") gone.add(machineId);
          else unreachable.set(machineId, error instanceof Error ? error.message : String(error));
        }
      }),
    );
    if (gone.size > 0) {
      await index.update((state) => {
        state.worktrees = state.worktrees.filter((one) => !gone.has(one.machineId));
      });
    }
    return { found, unreachable };
  };

  /** Take a removed worktree off its thread's list, and step the thread out of it. */
  const untrack = async (entry: IndexedWorktree, look: ThreadLook) => {
    if (entry.threadId === null || look === "gone") return;
    const threadId = entry.threadId;
    try {
      for (const resource of await listOf(threadId)) {
        const data = resource.data as { machine?: string; path?: string } | null;
        if (resource.kind !== "worktree" || data?.path !== entry.path) continue;
        await asPlugin(() => bb.call(resources.untrack, { threadId, resourceId: resource.id }));
      }
      const current = await asPlugin(() => bb.call(machines.current, { threadId }));
      if (current.machine?.id === entry.machineId && current.cwd?.startsWith(entry.path)) {
        await asPlugin(() => bb.call(machines.setCurrent, { threadId, machine: entry.machine }));
      }
    } catch (error) {
      bb.log.warn("git: a removed worktree stayed on its thread's list", { reason: String(error) });
    }
  };

  /**
   * Remove worktrees of the index, machine by machine, each where nothing would be lost, and
   * forget those that went. `why` is the rule that chose each, for the report.
   */
  const remove = async (
    chosen: { entry: IndexedWorktree; why?: string }[],
    looks: Map<string, ThreadLook>,
  ): Promise<WorktreeOutcome[]> => {
    const byMachine = new Map<string, { entry: IndexedWorktree; why?: string }[]>();
    for (const one of chosen) {
      byMachine.set(one.entry.machineId, [...(byMachine.get(one.entry.machineId) ?? []), one]);
    }
    const results: WorktreeOutcome[] = [];
    const machinesGone = new Set<string>();
    await Promise.all(
      [...byMachine.values()].map(async (list) => {
        for (const { entry, why } of list) {
          const told = (outcome: WorktreeOutcome["outcome"], reason: string, bytes?: number) =>
            results.push({
              machineId: entry.machineId,
              machine: entry.machine,
              path: entry.path,
              branch: entry.branch,
              outcome,
              reason: outcome === "removed" ? (why ?? "") : reason,
              ...(bytes === undefined ? {} : { bytes }),
            });
          const look = entry.threadId === null ? null : (looks.get(entry.threadId) ?? null);
          if (atWork(look)) {
            told("kept", "its thread is at work");
            continue;
          }
          try {
            const outcome = await run(entry.machineId, removeScript(entry, true), REMOVE_MS);
            const removal = outcome.timedOut
              ? { outcome: "failed" as const, reason: "it took too long", branchKept: true }
              : parseRemoval(outcome.output);
            told(removal.outcome, removal.reason, removal.bytes);
            if (removal.outcome === "removed") await untrack(entry, look);
          } catch (error) {
            const lost = error instanceof OpError && error.code === "not_found";
            if (lost) machinesGone.add(entry.machineId);
            told(
              "failed",
              lost ? "its machine is gone" : String(error instanceof Error ? error.message : error),
            );
          }
        }
      }),
    );
    const gone = results.filter((one) => one.outcome === "removed");
    if (gone.length > 0 || machinesGone.size > 0) {
      await index.update((state) => {
        state.worktrees = state.worktrees.filter(
          (one) => !machinesGone.has(one.machineId) && !gone.some((it) => same(it, one)),
        );
      });
    }
    return results;
  };

  bb.implement(git.noteWorktree, async ({ worktree }) => {
    await index.update((state) => {
      const at = state.worktrees.findIndex((one) => same(one, worktree));
      const before = at < 0 ? undefined : state.worktrees[at]!;
      const next: IndexedWorktree = {
        ...worktree,
        createdAt: before?.createdAt ?? worktree.createdAt,
        threadId: worktree.threadId ?? before?.threadId ?? null,
        ...(before?.pr === undefined ? {} : { pr: before.pr }),
        ...(worktree.pr === undefined ? {} : { pr: worktree.pr }),
      };
      if (at < 0) state.worktrees.push(next);
      else state.worktrees[at] = next;
    });
    return { ok: true as const };
  });

  bb.implement(git.forgetWorktree, async ({ machine, path, threadId, tracked }) => {
    const now = bb.now();
    await index.update((state) => {
      if (machine !== undefined && path !== undefined) {
        state.worktrees = state.worktrees.filter(
          (one) => one.machine !== machine || one.path !== path,
        );
      }
      if (threadId === undefined) return;
      for (const one of state.worktrees) {
        if (one.threadId !== threadId) continue;
        one.threadGoneAt ??= now;
        // Taken off the list before its thread went: a person keeping it.
        if (tracked !== undefined && !tracked.includes(one.path)) one.kept = true;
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
    // The machines to look on: those the index names, and the workspace's and the caller's own,
    // where worktrees nobody wrote down are looked for too.
    const byMachine = new Map<string, { given: IndexedWorktree[]; discover: boolean }>();
    const names = new Map<string, string>();
    for (const entry of state.worktrees) {
      const at = byMachine.get(entry.machineId) ?? { given: [], discover: false };
      at.given.push(entry);
      byMachine.set(entry.machineId, at);
      names.set(entry.machineId, entry.machine);
    }
    const listed = await bb.call(machines.list, { workspaceId }).catch(() => ({ machines: [] }));
    for (const machine of listed.machines) {
      if (!machine.realPrograms || machine.readOnly || machine.owner.startsWith("thread:"))
        continue;
      if (machine.online === false) continue;
      const at = byMachine.get(machine.id) ?? { given: [], discover: false };
      at.discover = true;
      byMachine.set(machine.id, at);
      names.set(machine.id, machine.name);
    }
    const { found, unreachable } = await survey(byMachine, sizes === true);

    // What the machines said goes back into the index: worktrees found are written down, and
    // those whose directory is gone are forgotten.
    const now = bb.now();
    const surveyed: { entry: IndexedWorktree; seen: Survey }[] = [];
    for (const [machineId, seen] of found) {
      for (const one of seen) {
        const entry = state.worktrees.find((it) => same(it, { machineId, path: one.path })) ?? {
          machineId,
          machine: names.get(machineId) ?? machineId,
          path: one.path,
          repository: one.repository,
          branch: one.branch,
          base: null,
          threadId: null,
          createdAt: now,
        };
        surveyed.push({ entry, seen: one });
      }
    }
    const looks = await lookAtAll(
      surveyed.flatMap(({ entry }) => (entry.threadId === null ? [] : [entry.threadId])),
    );
    const prs = new Map<string, Resource[]>();
    await Promise.all(
      [...looks].map(async ([threadId, look]) => {
        if (look !== null && look !== "gone") prs.set(threadId, await listOf(threadId));
      }),
    );
    await index.update((next) => {
      for (const { entry, seen } of surveyed) {
        const at = next.worktrees.findIndex((one) => same(one, entry));
        if (seen.missing) {
          if (at >= 0) next.worktrees.splice(at, 1);
          continue;
        }
        const look = entry.threadId === null ? null : looks.get(entry.threadId);
        const pr =
          entry.threadId === null
            ? undefined
            : pullRequestOf(prs.get(entry.threadId) ?? [], entry.branch);
        const updated: IndexedWorktree = {
          ...(at >= 0 ? next.worktrees[at]! : entry),
          ...(pr === undefined ? {} : { pr }),
        };
        if (look === "gone") updated.threadGoneAt ??= now;
        if (at >= 0) next.worktrees[at] = updated;
        else next.worktrees.push(updated);
      }
    });
    const after = await index.get();
    const worktrees: ListedWorktree[] = surveyed
      .filter(({ seen }) => !seen.missing)
      .map(({ entry, seen }) => {
        const kept = after.worktrees.find((one) => same(one, entry)) ?? entry;
        const look = kept.threadId === null ? null : (looks.get(kept.threadId) ?? null);
        const thread =
          look === null || look === "gone"
            ? null
            : {
                id: look.id,
                title: !look.private || look.ownerId === caller.user ? look.title : null,
                status: look.status,
                archivedAt: look.archivedAt,
                settledAt: look.settledAt,
                updatedAt: look.updatedAt,
              };
        const times = [
          seen.lastActivity === null ? null : seen.lastActivity * 1000,
          thread?.updatedAt ?? null,
        ].filter((one): one is number => one !== null);
        return {
          ...kept,
          thread,
          missing: false,
          dirty: seen.dirty,
          ahead: seen.ahead,
          size: seen.size,
          lastActivity: times.length === 0 ? null : Math.max(...times),
          inUse: seen.inUse,
        };
      });
    // What could not be looked at now is still shown, as the index last knew it.
    for (const entry of after.worktrees) {
      if (!unreachable.has(entry.machineId)) continue;
      worktrees.push({
        ...entry,
        thread: null,
        missing: false,
        dirty: 0,
        ahead: null,
        size: null,
        lastActivity: null,
        inUse: false,
      });
    }
    return {
      worktrees,
      unreachable: [...unreachable].map(([machineId, reason]) => ({
        machine: names.get(machineId) ?? machineId,
        reason,
      })),
      rules: after.rules,
      lastRun: after.lastRun,
    };
  });

  bb.implement(git.removeWorktrees, async ({ worktrees }) => {
    const state = await index.get();
    const chosen: { entry: IndexedWorktree }[] = [];
    const unknown: WorktreeOutcome[] = [];
    for (const wanted of worktrees) {
      const entry = state.worktrees.find((one) => same(one, wanted));
      // Only what the index holds: a path from anywhere else is nothing this removes.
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
    const looks = await lookAtAll(
      chosen.flatMap(({ entry }) => (entry.threadId === null ? [] : [entry.threadId])),
    );
    return { results: [...unknown, ...(await remove(chosen, looks))] };
  });

  /** Apply the rules: what is due goes, where nothing would be lost. */
  const sweep = async (by: WorktreeReport["by"]): Promise<WorktreeReport> => {
    const state = await index.get();
    const { rules } = state;
    const now = bb.now();
    // Only what a thread made and nobody chose to keep: a worktree found on a machine with no
    // thread behind it is a person's to remove.
    const candidates = state.worktrees.filter((one) => one.threadId !== null && one.kept !== true);
    const looks = await lookAtAll(candidates.map((one) => one.threadId!));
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
      if (rules.archivedDays !== null && put !== null && now - put >= rules.archivedDays * DAY) {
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
      const byMachine = new Map<string, { given: IndexedWorktree[]; discover: boolean }>();
      for (const entry of left) {
        const at = byMachine.get(entry.machineId) ?? { given: [], discover: false };
        at.given.push(entry);
        byMachine.set(entry.machineId, at);
      }
      const { found } = await survey(byMachine, false);
      const active = new Map<IndexedWorktree, number>();
      for (const entry of left) {
        const seen = found.get(entry.machineId)?.find((one) => one.path === entry.path);
        if (seen === undefined || seen.missing) continue;
        const look = looks.get(entry.threadId!);
        const times = [
          seen.lastActivity === null ? 0 : seen.lastActivity * 1000,
          look !== null && look !== "gone" && look !== undefined ? look.updatedAt : 0,
          entry.createdAt,
        ];
        active.set(entry, Math.max(...times));
      }
      if (rules.idleDays !== null) {
        for (const [entry, at] of active) {
          if (now - at >= rules.idleDays * DAY) due.set(entry, `idle ${rules.idleDays} days`);
        }
      }
      if (rules.keepAtMost !== null) {
        const perMachine = new Map<string, IndexedWorktree[]>();
        for (const entry of active.keys()) {
          if (due.has(entry)) continue;
          perMachine.set(entry.machineId, [...(perMachine.get(entry.machineId) ?? []), entry]);
        }
        for (const [machineId, list] of perMachine) {
          // Every worktree on the machine counts towards the cap; the least used go first.
          const total = state.worktrees.filter((one) => one.machineId === machineId).length;
          const going = [...due.keys()].filter((one) => one.machineId === machineId).length;
          let over = total - going - rules.keepAtMost;
          for (const entry of list.sort((a, b) => active.get(a)! - active.get(b)!)) {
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
    );
    const report: WorktreeReport = { at: now, by, results };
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

  let sweeping: Promise<WorktreeReport> | null = null;
  const once = (by: WorktreeReport["by"]) =>
    (sweeping ??= sweep(by).finally(() => {
      sweeping = null;
    }));

  bb.implement(git.sweepWorktrees, () => once("now"));

  bb.wake({
    tick: async () => {
      const state = await index.get();
      if (!anyRule(state.rules) || bb.now() < state.sweptAt + HOUR) return;
      await once("sweep").catch((error) =>
        bb.log.warn("git: the worktree sweep failed", { reason: String(error) }),
      );
    },
    next: async () => {
      const state = await index.get();
      return anyRule(state.rules) ? Math.max(state.sweptAt + HOUR, bb.now()) : null;
    },
  });
}
