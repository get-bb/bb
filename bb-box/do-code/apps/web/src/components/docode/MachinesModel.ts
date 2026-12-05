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
  /**
   * Set where nothing runs there whatever its daemon does: bb box's own computer, on a server set
   * to run no commands there. The backend's words, which start with its name.
   */
  readonly off?: string;
  readonly report?: MachineReport;
  /**
   * How its daemon stands against the one the server hands out: `current`, `updating` (it is
   * not, and keeps itself up to date) or `outdated` (it is not, and is replaced only by hand).
   */
  readonly daemon?: "current" | "updating" | "outdated";
  readonly createdAt: number;
}

/**
 * The computer a thread settled on and can no longer use (`machines.current`'s `lost`, the
 * server's `LostMachine`): removed by its owner, or no longer shared with the thread's creator.
 * `name` is null only for a thread settled before the server kept names.
 */
export interface LostMachine {
  readonly id: string;
  readonly name: string | null;
  readonly reason: "removed" | "unshared";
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
  /** `machines.current`'s `lost`: the computer it settled on, where it can no longer use it. */
  readonly lost?: LostMachine | null;
  readonly me: string | null;
  readonly members: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
  }>;
}): ThreadComputer | "none" | null {
  const { reads, tracked, current, me, members } = input;
  if (reads || current === undefined) {
    return tracked === null ? null : { name: tracked, detail: null };
  }
  if (current === null) {
    // Its computer was removed or is no longer shared: named, with why nothing runs, never
    // "No machine yet". The thread is not moved to another (the server keeps it bound).
    if (input.lost != null) return lostComputer(input.lost);
    return tracked === null ? "none" : { name: tracked, detail: null };
  }
  const whose = whoseComputer(current, me, members);
  const can =
    current.off !== undefined
      ? `${TURNED_OFF}.`
      : current.online === false
        ? `${OFFLINE}.`
        : current.readOnly
          ? "Read-only: reads files, runs nothing."
          : "Runs commands and changes files.";
  return { name: current.name, detail: `${whose}. ${can}` };
}

type Members = ReadonlyArray<{ readonly id: string; readonly name: string }>;

/** An offline computer, in words: its program is not connected, so no command runs there. */
const OFFLINE = "Offline: nothing runs there until its program is running";
/** The server's own computer, on a server set to run no commands there. */
const TURNED_OFF =
  "Turned off on this server: nothing runs there. Connect a computer of your own in Machines";

/** Whose a computer is, as the person reads it: hers, the server's, or a teammate's. */
export function whoseComputer(
  machine: Pick<Machine, "owner" | "ownerId">,
  me: string | null,
  members: Members,
): string {
  if (machine.ownerId === me) return "Your computer";
  if (machine.ownerId === null || !machine.owner.startsWith("user:")) {
    return "The server's computer";
  }
  return `${members.find((one) => one.id === machine.ownerId)?.name ?? "Someone"}'s computer`;
}

/**
 * The line under a computer in the new thread's picker: whose it is where it is not hers (as the
 * thread's card says), and that nothing runs there while it is offline ("Bea's, offline: nothing
 * runs until it is back"). Nothing for her own computer while it is online.
 */
export function computerNote(
  machine: Pick<Machine, "owner" | "ownerId" | "online">,
  me: string | null,
  members: Members,
): string | undefined {
  const whose =
    machine.ownerId === me ? null : whoseComputer(machine, me, members);
  if (machine.online !== false) return whose ?? undefined;
  // Said short: a menu's line is one line, on a phone too. "Bea's computer" is "Bea's" here.
  const until = "nothing runs until it is back";
  if (whose === null) return `Offline: ${until}`;
  return `${whose.replace(/ computer$/, "")}, offline: ${until}`;
}

/** The card for a computer the thread can no longer use: its name, and why nothing runs there. */
function lostComputer(lost: LostMachine): ThreadComputer {
  const name = lost.name ?? "Its computer";
  const why =
    lost.reason === "removed"
      ? `${name} was removed`
      : `${name} is no longer shared with you`;
  return {
    name,
    detail: `${why}, so nothing runs there. This thread does not move to another computer by itself.`,
  };
}
