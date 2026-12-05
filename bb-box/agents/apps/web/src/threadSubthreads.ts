// agents: the sub-threads a thread started, as its sub-agent cards, their tooltip and the
// thread's details panel draw them, read from Agents' own `ThreadState` (`subagentsOf` in
// `@bb-box/agents-client/subthreads`: the `subthread` calls that started each, and the rows their word
// came back as) and its runs. See DESIGN.md, "Translating a thread".
import type { ThreadRuns } from "@bb-box/agents-client/runs";
import {
  subagentsOf,
  type SubagentFacts,
} from "@bb-box/agents-client/subthreads";
import type { ThreadState } from "@bb-box/agents-protocol";
import type { NodeId, RunId, ThreadId } from "@bb-box/agents-shared/types";
import * as DateTime from "effect/DateTime";

/** A sub-thread a thread started, as its card says it. */
export interface Subthread {
  /** What the timeline's item for its card names it by: `subagent:<child thread id>`. */
  readonly id: NodeId;
  /** The thread that started it. */
  readonly threadId: ThreadId;
  /** The run whose call started it. */
  readonly runId: RunId | null;
  readonly childThreadId: ThreadId;
  readonly title: string;
  /** What it was asked to do. */
  readonly prompt: string;
  /** The `provider/model` it runs on, where the call that started it said. */
  readonly model: string | null;
  readonly status: SubagentFacts["status"];
  /** Its last word, once it came to rest. */
  readonly result: string | null;
  readonly startedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc | null;
  /** When the thread last said something of it. */
  readonly updatedAt: DateTime.Utc;
}

const same = (a: Subthread, b: Subthread): boolean =>
  a.id === b.id &&
  a.threadId === b.threadId &&
  a.runId === b.runId &&
  a.title === b.title &&
  a.prompt === b.prompt &&
  a.model === b.model &&
  a.status === b.status &&
  a.result === b.result &&
  DateTime.toEpochMillis(a.startedAt) === DateTime.toEpochMillis(b.startedAt) &&
  (a.completedAt === null
    ? b.completedAt === null
    : b.completedAt !== null &&
      DateTime.toEpochMillis(a.completedAt) ===
        DateTime.toEpochMillis(b.completedAt)) &&
  DateTime.toEpochMillis(a.updatedAt) === DateTime.toEpochMillis(b.updatedAt);

const utc = (ms: number) => DateTime.makeUnsafe(ms);

/**
 * The sub-threads a thread started, in the order of the calls that started them. `previous`
 * is what was said before: each one that did not change is given back as it was, so that a
 * card draws again only when its sub-thread changed.
 */
export function subthreadsOf(
  threadId: string,
  state: ThreadState | undefined,
  runs: ThreadRuns | undefined,
  previous: ReadonlyArray<Subthread> = [],
): ReadonlyArray<Subthread> {
  if (state === undefined || runs === undefined)
    return previous.length === 0 ? previous : [];
  const facts = subagentsOf(state);
  if (facts.size === 0) return previous.length === 0 ? previous : [];
  const before = new Map(previous.map((one) => [one.id, one]));
  const out: Subthread[] = [];
  state.messages.forEach((message, index) => {
    if (message.role === "user") return;
    for (const part of message.parts) {
      if (part.type !== "tool") continue;
      const one = facts.get(part.toolCallId);
      if (one === undefined) continue;
      const next: Subthread = {
        id: `subagent:${one.childId}` as NodeId,
        threadId: threadId as ThreadId,
        runId: (runs.runOf[index]?.id ?? null) as RunId | null,
        childThreadId: one.childId as ThreadId,
        title: one.title,
        prompt: one.prompt,
        model: one.model,
        status: one.status,
        result: one.result,
        startedAt: utc(part.startedAt ?? runs.times[index]!),
        completedAt: one.completedAt === null ? null : utc(one.completedAt),
        updatedAt: utc(one.at),
      };
      const kept = before.get(next.id);
      out.push(kept !== undefined && same(kept, next) ? kept : next);
    }
  });
  return out.length === previous.length &&
    out.every((one, i) => one === previous[i])
    ? previous
    : out;
}
