import type { PluginAccessRole } from "@get-bb/plugin-sdk";

/** Someone who uses this bb. */
export interface Person {
  readonly id: string;
  readonly name: string;
  /** The person whose bb this is. */
  readonly isOwner: boolean;
}

/** Where a role counts: one of bb's own places, or the whole bb. */
export type Place =
  | "bb"
  | { readonly thread: string }
  | { readonly project: string }
  | { readonly environment: string }
  | { readonly machine: string };

/**
 * The people who use this bb. What you ask is always about whoever made the call
 * you are in, also when that is an agent. Outside a call your plugin works on
 * its own: there is no person, and it may do everything.
 */
export interface People {
  /**
   * The person this call is for. An agent in a thread where several people write
   * is nobody's, so its call ends here with "not allowed".
   */
  me(): Promise<Person | null>;
  /** Everyone who uses this bb, with those who left if you ask for them. */
  list(options?: { readonly removed?: boolean }): Promise<readonly Person[]>;
  /** What the caller may do in a place. Null means they can't know it exists. */
  role(place: Place): Promise<PluginAccessRole | null>;
  /**
   * Go on only if the caller has this role there. Otherwise the call ends with
   * "not found" or "not allowed", as bb's own calls do.
   */
  require(role: PluginAccessRole, place: Place): Promise<void>;
  /**
   * Do something with the rights of one person, for work that starts later, such
   * as a schedule that they made. It fails once that person has left.
   */
  actAs<T>(personId: string, run: () => Promise<T>): Promise<T>;
}
