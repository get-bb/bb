import type { createStore, Occurrence } from "./store.js";

type Dependencies = {
  ctx: {
    signal: AbortSignal;
    people: { actAs(owner: string, run: () => Promise<void>): Promise<void> };
    threads: {
      send(
        thread: string,
        prompt: string,
        options: { mode: "queue-if-active" },
      ): Promise<{ delivery: "sent" | "queued" }>;
    };
    log: { warn(message: string): void };
  };
  store: ReturnType<typeof createStore>;
  target(thread: string): Promise<{
    ownerId: string;
    thread: {
      archivedAt: number | null;
      status: string;
      queuedMessageCount: number;
    };
  }>;
  provided: { refresh(name: "profile", thread: string): void };
  signal: AbortSignal;
  now?: () => number;
};

export async function sweep({
  ctx,
  store,
  target,
  provided,
  signal,
  now = Date.now,
}: Dependencies) {
  const stopped = () => signal.aborted || ctx.signal.aborted;
  if (stopped()) return;
  const cutoff = now();
  let after: Occurrence | undefined;
  while (!stopped()) {
    const page = store.due(cutoff, after);
    if (!page.length) return;
    for (const item of page) {
      if (stopped()) return;
      const { thread, owner, due } = item;
      let changed = false;
      try {
        await ctx.people.actAs(owner, async () => {
          if (stopped()) return;
          const { thread: bot, ownerId } = await target(thread);
          if (stopped()) return;
          if (ownerId !== owner || bot.archivedAt !== null) {
            changed = store.pauseDue(item);
            return;
          }
          if (bot.status !== "idle" || bot.queuedMessageCount > 0) return;

          const started = now();
          const prompt = store.claim(thread, owner, due, started);
          if (!prompt) return;
          let result;
          try {
            const message =
              "Scheduled check-in · " +
              new Date(due).toISOString() +
              "\n" +
              prompt;
            result = await ctx.threads.send(thread, message, {
              mode: "queue-if-active",
            });
          } catch {
            if (stopped()) return;
            changed = store.unconfirmed(thread, owner, started);
            ctx.log.warn("Unconfirmed bot check-in for " + thread);
            return;
          }
          if (!stopped())
            changed = store.finish(
              thread,
              owner,
              started,
              result.delivery === "queued" ? "Queued" : "Submitted",
            );
        });
      } catch {
        if (stopped()) return;
        changed = store.pauseDue(item) || changed;
        ctx.log.warn("Could not process bot check-in for " + thread);
      }
      if (changed && !stopped()) {
        try {
          provided.refresh("profile", thread);
        } catch {
          if (!stopped())
            ctx.log.warn("Could not refresh bot profile for " + thread);
        }
      }
    }
    after = page.at(-1);
  }
}
