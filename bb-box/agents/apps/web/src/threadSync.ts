import type { EnvironmentThreadStatus } from "~/model/state/threads";

export type ThreadSyncPhase = "loading" | "syncing";

export function resolveThreadSyncPhase(input: {
  readonly detailExists: boolean;
  readonly shellExists: boolean;
  readonly status: EnvironmentThreadStatus;
  /**
   * agents: whether the page is connected to the server. A thread opened again while it is
   * shows what was kept of it while its own socket catches up (a round trip or two): nothing to
   * say. "Syncing messages..." is for a page that lost the server and is not back yet. Said
   * at each switch, it came a moment after the thread and pushed it up, then went and let it
   * fall back.
   */
  readonly pageConnected?: boolean;
}): ThreadSyncPhase | null {
  if (!input.shellExists) {
    return null;
  }

  switch (input.status) {
    case "empty":
    case "cached":
    case "synchronizing":
      return input.detailExists
        ? input.pageConnected === true && input.status === "synchronizing"
          ? null
          : "syncing"
        : "loading";
    case "deleted":
    case "live":
      return null;
  }
}

export function threadSyncLabel(phase: ThreadSyncPhase): string {
  return phase === "loading" ? "Loading messages..." : "Syncing messages...";
}
