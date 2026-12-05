// Whether a person's new thread is private. A thread is for everyone here unless its starter
// makes it private, and that is chosen for one draft at a time in the composer ("Who sees this
// thread"): a draft nobody made private starts shared, whatever the backend keeps as the
// person's default (`users.current`'s `defaults.private`, which the page does not offer).
//
// The tab that sends a draft says, just before its launch, what that draft shows, naming the
// first message the launch will carry (`ThreadCommands.sayPlace`), and the launch reads what
// was said for its own thread and message, and no other. The page is the tab: what is said is
// kept here, for the launch a moment later, and nowhere else.
//
// Opening a teammate's thread is the page's own (`ThreadRows.open`, @bb-box/agents-client).

/** What a statement is for: the launch that carries this first message. */
export type PlaceFor = { messageId: string };

const keyOf = (threadId: string, what: PlaceFor) =>
  `${threadId}\u0000${what.messageId}`;

/** What one person's page said of the threads it is about to make. */
export type Places = {
  /** This draft makes a private thread, or one everyone here sees. */
  say(threadId: string, what: PlaceFor, hidden: boolean): void;
  /**
   * What `threads.create` is given for this thread: private where that was said for this very
   * launch, and shared otherwise (said, so that the person's default does not decide it).
   */
  place(threadId: string, what: PlaceFor): { private: boolean };
};

export function createPlaces(): Places {
  const said = new Map<string, boolean>();
  return {
    say(threadId, what, hidden) {
      said.set(keyOf(threadId, what), hidden);
    },
    place(threadId, what) {
      const key = keyOf(threadId, what);
      const hidden = said.get(key) === true;
      said.delete(key);
      return { private: hidden };
    },
  };
}
