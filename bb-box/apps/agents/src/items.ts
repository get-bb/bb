import type { WorkspaceItem } from "@bb-box/app-kit";
import type { ThreadSummary } from "@bb-box/agents-protocol";

/** Only directory facts for the viewer; no per-thread reads or workspace-wide counts. */
export function threadItems(
  threads: ThreadSummary[],
  viewer: string | undefined,
) {
  let working = 0,
    needsYou = 0;
  const items = threads.map((thread): WorkspaceItem => {
    const pending = thread.status === "waiting" || !!thread.facts?.pending;
    const busy = !pending && thread.status === "working";
    if (thread.archivedAt === null) {
      if (busy) working++;
      if (pending && thread.ownerId === viewer) needsYou++;
    }
    const status =
      thread.unread &&
      (thread.status === "error" ||
        thread.facts?.latestRun?.status === "failed")
        ? "unread-error"
        : pending
          ? "waiting-for-input"
          : busy
            ? "runtime"
            : thread.facts?.queued
              ? "queued-waiting"
              : thread.unread && thread.facts?.latestRun?.status === "completed"
                ? "unread-success"
                : undefined;
    return {
      label: thread.title,
      ...(thread.ownerName && { detail: thread.ownerName }),
      ...(status && { status }),
      path: `/${thread.id}`,
      updatedAt: thread.updatedAt,
    };
  });
  return {
    items,
    summary: `${working} working, ${needsYou} ${needsYou === 1 ? "needs" : "need"} you`,
  };
}
