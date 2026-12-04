/**
 * The names of the stores (`store/actor.ts`): the server's, which every thread shares, and each
 * person's own, which goes with the threads they start.
 */
export const SERVER_STORE = "server";

// The name a person's store has always had: what is sealed in it (model sign-ins) is bound to it.
const PERSON = "personal:";

/** A person's own store. */
export const personStore = (userId: string): string => `${PERSON}${userId}`;

/** Whose own store this is, or null for the server's. */
export const storeOwner = (store: string): string | null =>
  store.startsWith(PERSON) ? store.slice(PERSON.length) : null;
