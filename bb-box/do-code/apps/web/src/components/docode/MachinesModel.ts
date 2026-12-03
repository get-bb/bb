/**
 * Do Code's own: machines as the server describes them, and how they are said to a person.
 * The shapes are the server's (`plugins/machines/contract.ts`, `connector.ts`), copied because
 * the web app cannot import them.
 */
import { api } from "./api";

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
  /**
   * A computer held by bb box's Machines: the members it is shared with one by one (told only
   * to whoever it belongs to), and what sharing it means, in Machines' words.
   */
  readonly sharedWith?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly sharing?: string;
  readonly createdAt: number;
}

/** A computer asking to be paired, as it is shown to the person about to agree. */
export interface Pairing {
  readonly code: string;
  readonly name: string;
  readonly platform: string;
  readonly hostname: string;
  readonly home: string;
  readonly readOnly: boolean;
}

export const machinesApi = {
  /** The server's machines, what people share, and the caller's own computers. */
  list: (signal?: AbortSignal) =>
    api.get<{ machines: Machine[] }>("/machines", { ...(signal ? { signal } : {}) }),
  update: (machineId: string, change: { name?: string; shared?: boolean; readOnly?: boolean }) =>
    api.patch<Machine>(`/machines/${encodeURIComponent(machineId)}`, change),
  /** Share a computer with one member, or stop sharing it with them. */
  share: (machineId: string, member: string, shared: boolean) =>
    api.put<Machine>(
      `/machines/${encodeURIComponent(machineId)}/members/${encodeURIComponent(member)}`,
      { shared },
    ),
  /** The line a person runs on a computer to pair it. */
  install: (signal?: AbortSignal) =>
    api.get<{ command: string; server: string }>("/machines/install", {
      ...(signal ? { signal } : {}),
    }),
  /** Tell a paired computer's daemon to update itself now. `told` is whether it could be. */
  updateDaemon: (machineId: string) =>
    api.post<{ told: boolean }>(`/machines/${encodeURIComponent(machineId)}/update-daemon`, {}),
  remove: (machineId: string) =>
    api.delete<{ ok: true }>(`/machines/${encodeURIComponent(machineId)}`),
  pairing: (code: string, signal?: AbortSignal) =>
    api.get<Pairing>(`/machines/pairing/${encodeURIComponent(code)}`, {
      ...(signal ? { signal } : {}),
    }),
  pair: (code: string) => api.post<Machine>(`/machines/pairing/${encodeURIComponent(code)}`, {}),
};

/** What a machine reported it can do, as one line; `null` before it has connected once. */
export function capabilitiesInWords(report: MachineReport | undefined): string | null {
  const can = report?.capabilities;
  if (can === undefined) return null;
  const has = [
    can.realPrograms ? "real programs" : null,
    can.pty ? "a terminal" : null,
    can.ports ? "ports that can be opened" : null,
    can.screen ? "a screen" : null,
    can.browser ? "a browser" : null,
  ].filter((item): item is string => item !== null);
  return has.length === 0
    ? "It reported no programs, terminal or ports."
    : `Has ${has.join(", ")}.`;
}

/**
 * Who may use a computer besides whoever it belongs to, in a few words: everyone, one member by
 * name, or how many; null when nobody else may.
 */
export function sharedInWords(machine: Pick<Machine, "shared" | "sharedWith">): string | null {
  if (machine.shared) return "Shared with everyone";
  const some = machine.sharedWith ?? [];
  if (some.length === 0) return null;
  if (some.length === 1) return `Shared with ${some[0]!.name}`;
  if (some.length === 2) return `Shared with ${some[0]!.name} and ${some[1]!.name}`;
  return `Shared with ${some.length} people`;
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

/** `darwin` is macOS to a person. */
export function platformLabel(platform: string): string {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform;
}

export const isPersonsComputer = (machine: Machine): boolean => machine.owner.startsWith("user:");

/** The day a machine was added, as the settings pages write dates. */
export function addedOn(createdAt: number): string {
  return new Date(createdAt).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** What a name becomes on the server: lowercase letters, digits and hyphens. */
export const MACHINE_NAME_HINT = "Lowercase letters, digits and hyphens, 40 at most.";
