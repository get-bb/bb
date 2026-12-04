/**
 * Do Code's own: machines as the server describes them, and how a thread's card says one. A
 * person's computers are looked after in Machines' own page.
 * The shapes are the server's (`plugins/machines/contract.ts`, `connector.ts`), copied because
 * the web app cannot import them.
 */
export interface ConnectorTraits {
  readonly provision: "api" | "enrolled";
  readonly lifecycle: "managed" | "external";
  readonly state: "blank" | "lived-in";
  readonly transport: "link" | "direct";
}

export interface MachineCapabilities {
  readonly realPrograms: boolean;
  readonly pty: boolean;
  readonly ports: boolean;
  readonly screen: boolean;
  readonly browser: boolean;
}

/** What a machine said of itself when its daemon connected. */
export interface MachineReport {
  readonly platform: string;
  readonly arch: string;
  readonly home: string;
  readonly capabilities?: Partial<MachineCapabilities>;
}

export interface Machine {
  readonly id: string;
  readonly name: string;
  readonly connector: string;
  readonly traits: ConnectorTraits;
  /** `workspace`, `user:<id>` or `thread:<id>`. */
  readonly owner: string;
  /** Whoever added or paired it. */
  readonly ownerId: string | null;
  readonly readOnly: boolean;
  readonly shared: boolean;
  /** A machine reached through its daemon: whether the daemon is connected now. */
  readonly online?: boolean;
  readonly report?: MachineReport;
  /**
   * How its daemon stands against the one the server hands out: `current`, `updating` (it is
   * not, and keeps itself up to date) or `outdated` (it is not, and is replaced only by hand).
   */
  readonly daemon?: "current" | "updating" | "outdated";
  readonly createdAt: number;
}

/** What a thread's details card says of the computer the thread works on. */
export interface ThreadComputer {
  readonly name: string;
  /** Whose it is, and what the thread can do there: for its creator only. */
  readonly detail: string | null;
}

/**
 * The computer a thread's card names. Its creator is told it by the backend (`machines.current`,
 * which only they may ask): its name, whose it is and what the thread can do there. Whoever else
 * reads the thread sees the name where what the thread tracked says it, and nothing otherwise.
 * `none` only where the backend says the thread has no computer at all; null where there is
 * nothing to say.
 */
/**
 * Whether a thread's card has nothing to say to this person: one she reads, which tracked no
 * worktree. Its computer is its creator's to be told (`machines.current`), so there is no name
 * she may know, nor a branch or changes; the card, and its toggle, are not drawn.
 */
export function threadCardIsEmpty(input: {
  readonly reads: boolean;
  readonly worktreePath: string | null | undefined;
}): boolean {
  return input.reads && input.worktreePath == null;
}

export function threadComputerOf(input: {
  readonly reads: boolean;
  /** The machine named by what the thread tracked, if anything. */
  readonly tracked: string | null;
  /** `machines.current`'s machine for the creator: undefined until it answers, or if it failed. */
  readonly current: Machine | null | undefined;
  readonly me: string | null;
  readonly members: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}): ThreadComputer | "none" | null {
  const { reads, tracked, current, me, members } = input;
  if (reads || current === undefined) {
    return tracked === null ? null : { name: tracked, detail: null };
  }
  if (current === null) return tracked === null ? "none" : { name: tracked, detail: null };
  const whose =
    current.ownerId === me
      ? "Your computer"
      : current.ownerId === null || !current.owner.startsWith("user:")
        ? "The server's computer"
        : `${members.find((one) => one.id === current.ownerId)?.name ?? "Someone"}'s computer`;
  const can = current.readOnly
    ? "Read-only: reads files, runs nothing."
    : "Runs commands and changes files.";
  return { name: current.name, detail: `${whose}. ${can}` };
}
