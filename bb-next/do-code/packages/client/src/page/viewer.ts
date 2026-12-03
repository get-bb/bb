// Who the page is for (`Viewer`), and the seam to what answers for their threads: the threads the
// page follows and the composer's commands. `createSession` takes `PersonHubs` (hub.ts).
import type { CallOptions, SessionUser } from "./host.ts";
import type { ThreadViews } from "./threadViews.ts";
import type { ThreadCommands } from "./threadCommands.ts";

/** The signed-in person the page is for, and Do Code's backend as them. */
export type Viewer = {
  readonly user: SessionUser;
  /** The workspace the page acts in, where every thread it starts lives (home.ts). */
  readonly workspace?: string;
  /** An operation of Do Code's API as this person (`PageHost.call`). */
  call(op: string, input: unknown, options?: CallOptions): Promise<unknown>;
};

export type PersonHubs = {
  /**
   * Keep what is kept for this person (their hub) while the page's connection is up; what is
   * returned lets go of it. Optional: a backend that keeps nothing has nothing to hold.
   */
  hold?(viewer: Viewer): () => void;
  /** The person's threads as the page's timeline draws them (threadViews.ts). */
  views(viewer: Viewer): ThreadViews;
  /** The composer's commands, as this person (threadCommands.ts). */
  commands(viewer: Viewer): ThreadCommands;
};

/** Sequences come from the clock, so they keep rising across restarts with nothing stored. */
/** Sequences from the clock, always rising. `after`: the one given is past one numbered elsewhere. */
export function sequenceClock(): (after?: number) => number {
  let last = 0;
  return (after = 0) => (last = Math.max(last + 1, Date.now() * 1000, after + 1));
}
