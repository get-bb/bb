import type { Sandbox } from "@do-code/sandbox";

/**
 * What differs between one kind of machine and another, as four answers. Every rule about
 * machines is written against these, and none against what a machine is called: a person's own
 * computer is the machine whose answers are `enrolled`, `external`, `lived-in`.
 */
export type ConnectorTraits = {
  /** The app can make one on demand, or a person adds one. */
  provision: "api" | "enrolled";
  /** The app starts, stops and deletes it, or only learns whether it is online. */
  lifecycle: "managed" | "external";
  /** It starts empty from an image, or it has someone's things on it. */
  state: "blank" | "lived-in";
  /** The machine's daemon dials in, or the server calls the provider. */
  transport: "link" | "direct";
};

/** What a machine can do, as its daemon said when it connected, or as its connector says. */
export type MachineCapabilities = {
  /** Real programs: git, a package manager, a compiler. */
  realPrograms: boolean;
  pty: boolean;
  ports: boolean;
  screen: boolean;
  browser: boolean;
};

/** What a machine reported of itself when it connected. */
export type MachineReport = {
  platform: string;
  arch: string;
  home: string;
  capabilities: MachineCapabilities;
};

/**
 * How the daemon is started on a machine so that it dials in and enrolls as that machine: a
 * shell command, and the environment it reads the server's address and its token from. The
 * token enrolls once, and is good for nothing else.
 */
export type Boot = { command: string; env: Record<string, string> };

/**
 * Called by a connector as each step of making or starting a machine finishes, with the step's
 * name: the app times them, and says in one log line where the time of a start went.
 */
export type Lap = (step: string) => void;

/** What a connector is asked to make. */
export type MachineSpec = { name: string; boot: Boot; size?: string; image?: string; lap?: Lap };

type ConnectorBase = {
  id: string;
  label: string;
  description: string;
  traits: ConnectorTraits;
  /** What the deployment is missing for it, as the end of a sentence, or undefined if it can work. */
  lacks?(): string | undefined;
};

/**
 * A place that cannot run a process of ours, or that is driven through its provider: the whole
 * `Sandbox` is the connector's to supply. It is cheap to open and starts nothing until used,
 * and the same key must always lead to the same machine.
 */
export type DirectConnector = ConnectorBase & {
  traits: ConnectorTraits & { transport: "direct" };
  /** Whether it has real programs: git, a package manager, a compiler. */
  realPrograms: boolean;
  /**
   * True for a kind that keeps its files with the thread that asks: every thread then has one
   * to itself, and there is none to add to a workspace.
   */
  perThread?: boolean;
  /**
   * The machine behind `key`. `actor` is the thread asking, for a kind whose files live with
   * one thread; such a kind has no machine to give where no thread is asking.
   */
  open(
    key: string,
    actor: { name: string; sql: unknown } | null,
    machine?: { name: string; home: string | null },
  ): Sandbox | undefined;
  /**
   * For a connector whose machines belong to people and are held elsewhere (the Machines app):
   * the ones a thread `member` started may use, each with the member it belongs to, and none
   * where they have none. The first is where `member` works by default: the thread is given it,
   * and works there until it settles on another, though it has someone's things on it.
   */
  startersMachines?(member: string): Promise<
    {
      key: string;
      name: string;
      home: string;
      owner: string;
      shared: boolean;
      readOnly: boolean;
    }[]
  >;
  /** Whether `member` may use the machine behind `key`: who a thread answers may not. */
  mayUse?(key: string, member: string): Promise<boolean>;
  /**
   * For the same kind of connector: what a person does with those computers, done where they
   * are held, for the member asking. Listed beside the machines Do Code keeps, and paired,
   * renamed, shared and removed there.
   */
  held?: HeldComputers;
};

/** A computer as the app that holds it tells a member of it. */
export type HeldComputer = {
  key: string;
  name: string;
  /** The member it belongs to. */
  owner: string;
  /** Shared with every member. */
  shared: boolean;
  /** The members it is shared with one by one: told only to whoever may change it. */
  sharedWith: string[];
  /** What sharing it means, in words: commands run there as the user its daemon runs as. */
  sharing: string;
  readOnly: boolean;
  online: boolean;
  platform: string | null;
  arch: string | null;
  hostname: string | null;
  home: string | null;
  terminals: boolean;
  daemon: "current" | "updating" | "outdated" | null;
  createdAt: number;
};

/**
 * Pairing and looking after computers held by another app, each for the member asking: that app
 * decides what they may do, and says so in words when not (thrown as `OpError`s).
 */
export type HeldComputers = {
  list(member: string): Promise<HeldComputer[]>;
  /** The line a person runs on a computer to pair it. */
  install(member: string): Promise<{ command: string; server: string }>;
  pairing(
    code: string,
    member: string,
  ): Promise<{
    code: string;
    name: string;
    platform: string;
    hostname: string;
    home: string;
    readOnly: boolean;
  }>;
  pair(
    input: { code: string; name?: string; shared?: boolean },
    member: string,
  ): Promise<HeldComputer>;
  update(
    key: string,
    change: { name?: string; shared?: boolean; readOnly?: boolean },
    member: string,
  ): Promise<HeldComputer>;
  share(key: string, other: string, shared: boolean, member: string): Promise<HeldComputer>;
  remove(key: string, member: string): Promise<void>;
  updateDaemon(key: string, member: string): Promise<boolean>;
};

/**
 * A sandbox at a provider, with the daemon in it. The connector is only how one comes to exist
 * and how it is switched on and off: commands, files, jobs and ports are the daemon's, over the
 * link, and so nothing here knows about them.
 */
export type ProvisionedConnector = ConnectorBase & {
  traits: ConnectorTraits & { provision: "api"; transport: "link" };
  /** Make one and start the daemon in it with `spec.boot`. */
  create(spec: MachineSpec): Promise<{ externalId: string }>;
  /** Start one that was stopped. Its daemon enrolls again, with the fresh token in `boot`. */
  start(externalId: string, boot: Boot, lap?: Lap): Promise<void>;
  stop(externalId: string): Promise<void>;
  /** Delete it with everything on it. One that is already gone is not an error. */
  destroy(externalId: string): Promise<void>;
  status(externalId: string): Promise<"running" | "stopped" | "missing">;
  /**
   * Word that the machine is being worked on, for a provider that stops what it takes to be
   * idle and cannot see what goes over the daemon's link. Sent while it is used, not more often
   * than every few minutes. Absent where the provider stops nothing by itself.
   */
  used?(externalId: string): Promise<void>;
  /** What the daemon last wrote on the machine, where that can be read without the daemon. */
  daemonLog?(externalId: string): Promise<string>;
};

/** A place a person brings. There is nothing to call: only what to tell them to run. */
export type EnrolledConnector = ConnectorBase & {
  traits: ConnectorTraits & { provision: "enrolled"; transport: "link" };
  /** What a person runs on the machine to add it, given the app's address. */
  instructions(origin: string): string;
};

export type MachineConnector = DirectConnector | ProvisionedConnector | EnrolledConnector;

export const isDirect = (connector: MachineConnector): connector is DirectConnector =>
  connector.traits.transport === "direct";
export const isProvisioned = (connector: MachineConnector): connector is ProvisionedConnector =>
  connector.traits.provision === "api" && connector.traits.transport === "link";

/**
 * How a kind of machine was described before connectors. Still accepted, as a direct connector
 * the app makes on demand.
 */
export type MachineProvider = {
  kind: string;
  label: string;
  description: string;
  realPrograms: boolean;
  /** Whether one machine of this kind can serve several threads. */
  shared: boolean;
  lacks?(): string | undefined;
  create: DirectConnector["open"];
};

export function fromProvider(provider: MachineProvider): DirectConnector {
  return {
    id: provider.kind,
    label: provider.label,
    description: provider.description,
    traits: { provision: "api", lifecycle: "managed", state: "blank", transport: "direct" },
    realPrograms: provider.realPrograms,
    perThread: !provider.shared,
    ...(provider.lacks === undefined ? {} : { lacks: () => provider.lacks!() }),
    open: provider.create,
  };
}

/** Who a machine belongs to: the thread that started it, a person, or the workspace. */
export type MachineOwner = `thread:${string}` | `user:${string}` | "workspace";

/** As much of a machine as the rules go by. */
export type Ruled = { traits: ConnectorTraits; owner: MachineOwner };

/**
 * The rules, each written against traits and ownership. Nothing else in the app decides any of
 * these, and none of them asks what kind a machine is.
 */
export const rules = {
  /** May be meant by a call that names no machine. */
  pickedUnnamed: (machine: Ruled): boolean =>
    !rules.neverByDefault(machine) &&
    ((machine.traits.provision === "api" && machine.traits.state === "blank") ||
      machine.owner === "workspace"),
  /** Has somebody's things on it, so it is used only when it is named. */
  neverByDefault: (machine: Ruled): boolean => machine.traits.state === "lived-in",
  /** Whether a thread may still use it is asked at every use, and not every few seconds. */
  checkedEveryUse: (machine: Ruled): boolean => machine.traits.state === "lived-in",
  /** A thread that needs a machine and was told none is given one of these, of its own. */
  startedForAThread: (traits: ConnectorTraits): boolean =>
    traits.provision === "api" && traits.state === "blank" && traits.transport === "link",
  /** The agent may start one itself; any other has to be brought by a person. */
  agentMayAdd: (traits: ConnectorTraits): boolean =>
    traits.provision === "api" && traits.transport === "link",
  /** Stopped when its thread lets go of it, and deleted with its thread. */
  endsWithThread: (machine: Ruled, threadId: string): boolean =>
    machine.traits.lifecycle === "managed" && machine.owner === `thread:${threadId}`,
  /** The app can switch it on and off; any other is there or it is not. */
  switchable: (traits: ConnectorTraits): boolean =>
    traits.lifecycle === "managed" && traits.transport === "link",
  /** Has a person who decides who else uses it: sharing and requests are about these. */
  hasAPersonToAsk: (machine: Ruled): boolean =>
    machine.traits.provision === "enrolled" && machine.owner.startsWith("user:"),
  /** How the agent is told to work there. */
  advice: (traits: ConnectorTraits): string =>
    traits.state === "blank"
      ? "it started empty: clone what you need and work in the clone"
      : "it has someone's files and logins on it: look before you touch, and consider a worktree instead of working in their checkout",
  /** A machine's traits as a person would say them. */
  inWords: (traits: ConnectorTraits): string =>
    [
      traits.provision === "api" ? "made on demand" : "added by a person",
      traits.lifecycle === "managed"
        ? "started and stopped by the app"
        : "online when its owner has it on",
      traits.state === "blank" ? "starts empty" : "has someone's things on it",
      traits.transport === "link" ? "reached through its daemon" : "reached through its provider",
    ].join(", "),
};
