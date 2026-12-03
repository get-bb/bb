/** Someone as others see them: enough to draw their face and say their name. */
export type Person = {
  id: string;
  name: string;
  image: string | null;
};

/** Where someone is right now, as the others see it. */
export type Presence = {
  userId: string;
  /** The thread they have open, if any. */
  threadId: string | null;
  /** They are writing a message in that thread. */
  typing: boolean;
};

/** What a client tells the server about itself. Sent whenever it changes. */
export type PresenceUpdate = { threadId: string | null; typing?: boolean };
