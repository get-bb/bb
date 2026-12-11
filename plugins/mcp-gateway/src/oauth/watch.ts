import type { OAuthConnection, OAuthManager } from "./manager.js";

export const WATCH_INTERVAL_MS = 60_000;
export const USE_WINDOW_MS = 24 * 60 * 60_000;
const RENEW_AHEAD_MS = 60_000;

export interface SignInWatch {
  used(threadId: string, connectionId: string): void;
  forgetThread(threadId: string): void;
  check(): Promise<void>;
  close(): void;
}

export function createSignInWatch(deps: {
  oauth: Pick<OAuthManager, "renewDue">;
  connections(): readonly OAuthConnection[];
  ended(connection: OAuthConnection, threadIds: string[]): void;
  reachable(threadId: string, connectionId: string): Promise<boolean>;
  log(event: string, detail?: Record<string, unknown>): void;
  now?: () => number;
  intervalMs?: number;
  windowMs?: number;
}): SignInWatch {
  const now = deps.now ?? Date.now;
  const intervalMs = deps.intervalMs ?? WATCH_INTERVAL_MS;
  const windowMs = deps.windowMs ?? USE_WINDOW_MS;
  const users = new Map<string, Map<string, number>>();
  let running: Promise<void> | null = null;

  const prune = (): void => {
    const cutoff = now() - windowMs;
    for (const [connectionId, threads] of users) {
      for (const [threadId, at] of threads) {
        if (at < cutoff) threads.delete(threadId);
      }
      if (threads.size === 0) users.delete(connectionId);
    }
  };

  const pass = async (): Promise<void> => {
    prune();
    const ended = await deps.oauth.renewDue(deps.connections(), {
      aheadMs: intervalMs + RENEW_AHEAD_MS,
      renews: (connectionId) => users.has(connectionId),
    });
    for (const connection of ended) {
      const used = [...(users.get(connection.id)?.keys() ?? [])];
      const reachable = await Promise.all(
        used.map((threadId) =>
          deps.reachable(threadId, connection.id).catch(() => false),
        ),
      );
      const threadIds = used.filter((_, index) => reachable[index]);
      deps.log("sign-in-ended-in-background", {
        slug: connection.slug,
        threads: threadIds.length,
        skipped: used.length - threadIds.length,
      });
      deps.ended(connection, threadIds);
    }
  };

  const check = (): Promise<void> => {
    if (running !== null) return running;
    const attempt = pass()
      .catch((error: unknown) =>
        deps.log("sign-in-watch-failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        running = null;
      });
    running = attempt;
    return attempt;
  };

  const timer = setInterval(() => void check(), intervalMs);
  timer.unref?.();

  return {
    used(threadId, connectionId) {
      let threads = users.get(connectionId);
      if (threads === undefined) {
        threads = new Map();
        users.set(connectionId, threads);
      }
      threads.set(threadId, now());
    },
    forgetThread(threadId) {
      for (const [connectionId, threads] of users) {
        threads.delete(threadId);
        if (threads.size === 0) users.delete(connectionId);
      }
    },
    check,
    close() {
      clearInterval(timer);
    },
  };
}
