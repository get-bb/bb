// Where a person's new thread lives. Every thread starts in the workspace the frame was opened
// in, the one its members share: threads are for all of them unless private. The backend keeps a
// personal workspace for each person beside it, which the page does not offer (`threads.create`
// with no workspace would put the thread there, so the page always names one).
//
// Whether a thread is private is the person's choice in the composer ("Who sees this thread").
// The tab that sends a draft says, just before its launch, what that draft shows, naming the
// first message the launch will carry (`ThreadCommands.sayPlace`), and the launch reads what
// was said for its own thread and message, and no other. A thread made by a `thread.create`
// command (a plan carried out in a new thread) has no first message and an id no other draft
// has: its tab says what the thread it came from is. The page is the tab: what is said is kept
// here, for the launch a moment later, and nowhere else.
//
// Opening a teammate's thread is the page's own (`ThreadRows.open`, @do-code/client).
import type { Viewer } from "./viewer.ts";

/**
 * Where a new thread lives (`users.home`): `workspaceId` null is their personal workspace.
 * `private` only means something in a team.
 */
export type NewThreadHome = { workspaceId: string | null; private: boolean };

const PERSONAL: NewThreadHome = { workspaceId: null, private: false };
/**
 * What a statement is for: the launch that carries this first message, or the `thread.create`
 * command for a thread id the tab has just made up (a plan carried out in a new thread).
 */
export type PlaceFor = { messageId: string } | { command: true };

export function parseHome(value: unknown): NewThreadHome {
  if (typeof value !== "object" || value === null) return PERSONAL;
  const { workspaceId, private: hidden } = value as { workspaceId?: unknown; private?: unknown };
  if (typeof workspaceId !== "string" || workspaceId === "") return PERSONAL;
  return { workspaceId, private: hidden === true };
}

const keyOf = (threadId: string, what: PlaceFor) =>
  `${threadId}\u0000${"command" in what ? "command" : what.messageId}`;

/** What one person's page said of the threads it is about to make. */
export type Places = {
  /** This draft (or command) makes a private thread, or one everyone in the workspace sees. */
  say(threadId: string, what: PlaceFor, hidden: boolean): void;
  /**
   * What `threads.create` is given for this thread: the person's workspace, and private where
   * that was said for this very launch. Nothing at all where the page has no workspace of its
   * own (the backend then makes it the person's own).
   */
  place(threadId: string, what: PlaceFor): Record<string, unknown>;
};

export function createPlaces(viewer: Viewer): Places {
  const said = new Map<string, boolean>();
  return {
    say(threadId, what, hidden) {
      said.set(keyOf(threadId, what), hidden);
    },
    place(threadId, what) {
      if (viewer.workspace === undefined) return {};
      const key = keyOf(threadId, what);
      const hidden = said.get(key) === true;
      said.delete(key);
      return { workspaceId: viewer.workspace, ...(hidden ? { private: true } : {}) };
    },
  };
}
