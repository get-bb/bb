import {
  listLinkedEnvironmentStatusesByThreadIds,
  listThreadIdsLinkedToEnvironment,
} from "@bb/db";
import type { EnvironmentChangeKind } from "@bb/domain";
import type { AppDeps } from "../../types.js";

const WORK_ENVIRONMENT_CHANGE_KINDS: ReadonlySet<EnvironmentChangeKind> =
  new Set(["environment-created", "metadata-changed", "status-changed"]);

/**
 * Tells every thread that links an environment when that environment is made,
 * changes state or is destroyed. A thread's response lists the environments it
 * links (`workEnvironmentIds`), and nothing about the thread's own row changes
 * when one of them does, so without this a client would keep the list it first
 * read.
 *
 * An environment's metadata changes far more often than its state does, so a
 * thread is told only when the environments it links, or the state of one,
 * differ from what it was last told. Attaching and detaching tell the thread
 * themselves.
 */
export function notifyThreadsOfWorkEnvironmentChanges(
  deps: Pick<AppDeps, "db" | "hub">,
): () => void {
  const toldByThreadId = new Map<string, string>();
  return deps.hub.onChangedMessage((message) => {
    if (message.entity === "thread") {
      if (
        message.id !== undefined &&
        message.changes.includes("thread-deleted")
      ) {
        toldByThreadId.delete(message.id);
      }
      return;
    }
    if (
      message.entity !== "environment" ||
      message.id === undefined ||
      !message.changes.some((change) =>
        WORK_ENVIRONMENT_CHANGE_KINDS.has(change),
      )
    ) {
      return;
    }
    const threadIds = listThreadIdsLinkedToEnvironment(deps.db, message.id);
    if (threadIds.length === 0) return;
    const linkedByThreadId = listLinkedEnvironmentStatusesByThreadIds(deps.db, {
      threadIds,
    });
    for (const threadId of threadIds) {
      const linked = (linkedByThreadId.get(threadId) ?? [])
        .map(
          (environment) => `${environment.environmentId}:${environment.status}`,
        )
        .sort()
        .join(",");
      if (toldByThreadId.get(threadId) === linked) continue;
      toldByThreadId.set(threadId, linked);
      deps.hub.notifyThread(threadId, ["environment-changed"]);
    }
  });
}
