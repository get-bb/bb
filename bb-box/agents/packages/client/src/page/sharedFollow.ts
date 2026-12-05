// One socket per person for everything a page hears of the member's events: the sidebar's rows
// (`createThreadRows`) follow them, and with this each follower hears the one socket the first
// of them opened. It is closed when the last lets
// go, and an end of its own is told to everyone that was hearing it, each of whom opens it
// again (the first to do so opens it for the rest).
import type { MemberEvent } from "@bb-box/agents-protocol";
import type { FollowMember } from "./hub.ts";
import type { Viewer } from "./viewer.ts";

type Handlers = { event(event: MemberEvent): void; closed(): void };

type Shared = {
  readonly hearers: Set<Handlers>;
  /** The socket's stop, once open; undefined when it could not be opened. */
  readonly opening: Promise<(() => void) | undefined>;
  stop: (() => void) | undefined;
  ended: boolean;
};

/** `follow`, shared: one socket per person, however many follow it. */
export function shareFollow(follow: FollowMember): FollowMember {
  const open = new Map<string, Shared>();
  return async (viewer: Viewer, handlers: Handlers) => {
    const key = viewer.user.id;
    let shared = open.get(key);
    if (shared === undefined) {
      const hearers = new Set<Handlers>();
      const made: Shared = {
        hearers,
        stop: undefined,
        ended: false,
        opening: follow(viewer, {
          event(event) {
            for (const hearer of [...hearers]) hearer.event(event);
          },
          closed() {
            made.ended = true;
            if (open.get(key) === made) open.delete(key);
            for (const hearer of [...hearers]) hearer.closed();
            hearers.clear();
          },
        }).then(
          (stop) => {
            made.stop = stop;
            if (stop === undefined && open.get(key) === made) open.delete(key);
            return stop;
          },
          () => {
            if (open.get(key) === made) open.delete(key);
            return undefined;
          },
        ),
      };
      shared = made;
      open.set(key, made);
    }
    const joined = shared;
    joined.hearers.add(handlers);
    const stop = await joined.opening;
    if (stop === undefined || joined.ended) {
      joined.hearers.delete(handlers);
      return undefined;
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      joined.hearers.delete(handlers);
      if (joined.hearers.size > 0) return;
      if (open.get(key) === joined) open.delete(key);
      joined.stop?.();
    };
  };
}
