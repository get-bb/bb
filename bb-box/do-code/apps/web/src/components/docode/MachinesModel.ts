/**
 * Do Code's own: machines as the server describes them, and how they are said to a person.
 * The shapes are the server's (`plugins/machines/contract.ts`, `connector.ts`), copied because
 * the web app cannot import them.
 */
import { api } from "./api";
import type { WorkspaceSummary } from "./workspaces";
import { workspaceLabel } from "./workspaces";

export interface ConnectorTraits {
  readonly provision: "api" | "enrolled";
  readonly lifecycle: "managed" | "external";
  readonly state: "blank" | "lived-in";
  readonly transport: "link" | "direct";
}

/** A connector the deployment offers for adding a machine to a workspace. */
export interface MachineKind {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly traits: ConnectorTraits;
  /** Whether a workspace can add one. Not so for a kind every thread already has its own of. */
  readonly addable: boolean;
}

/** `machines.kinds`: what the deployment offers, and what a thread's own sandbox is made from. */
export interface MachineKinds {
  readonly kinds: ReadonlyArray<MachineKind>;
  /** The connector a thread of this workspace gets its own sandbox from, or `none`. */
  readonly default: string;
  /** What that is where a workspace has not chosen. */
  readonly deploymentDefault: string;
  /** What the deployment names that no machine kind is called, in a sentence, if anything. */
  readonly misnamed?: string;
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
  readonly workspaceId: string;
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
  /** The machines of a workspace, and the caller's own computers wherever they are. */
  list: (workspaceId: string | undefined, signal?: AbortSignal) =>
    api.get<{ machines: Machine[] }>("/machines", {
      query: { workspaceId },
      ...(signal ? { signal } : {}),
    }),
  /** The kinds on offer, and the sandbox default of `workspaceId` (the deployment's without one). */
  kinds: (workspaceId: string | undefined, signal?: AbortSignal) =>
    api.get<MachineKinds>("/machines/kinds", {
      query: { workspaceId },
      ...(signal ? { signal } : {}),
    }),
  /** An admin's: `kind` is a connector, `none`, or `null` for the deployment's default. */
  setDefault: (input: { workspaceId: string; kind: string | null }) =>
    api.put<{ default: string }>("/machines/default", input),
  create: (input: { workspaceId: string; kind: string; name?: string }) =>
    api.post<Machine>("/machines", input),
  /** `workspaceId` moves a paired computer; it is no longer shared afterwards. */
  update: (machineId: string, change: { name?: string; shared?: boolean; workspaceId?: string }) =>
    api.patch<Machine>(`/machines/${encodeURIComponent(machineId)}`, change),
  /** Tell a paired computer's daemon to update itself now. `told` is whether it could be. */
  updateDaemon: (machineId: string) =>
    api.post<{ told: boolean }>(`/machines/${encodeURIComponent(machineId)}/update-daemon`, {}),
  remove: (machineId: string) =>
    api.delete<{ ok: true }>(`/machines/${encodeURIComponent(machineId)}`),
  pairing: (code: string, signal?: AbortSignal) =>
    api.get<Pairing>(`/machines/pairing/${encodeURIComponent(code)}`, {
      ...(signal ? { signal } : {}),
    }),
  pair: (code: string, input: { workspaceId: string }) =>
    api.post<Machine>(`/machines/pairing/${encodeURIComponent(code)}`, input),
};

/** The setting that means a thread gets no sandbox of its own (the server's `NONE`). */
export const NO_SANDBOX = "none";

/** The kinds an "add machine" dialog offers: the ones the server would not refuse. */
export const addableKinds = (kinds: ReadonlyArray<MachineKind>): MachineKind[] =>
  kinds.filter((kind) => kind.addable);

/**
 * Whether a kind can be what a thread's own sandbox is made from: one the server drives
 * itself, or one it starts on demand with a daemon in it (the server's `givesAThreadOne`).
 */
export const startsForAThread = (traits: ConnectorTraits): boolean =>
  traits.transport === "direct" || (traits.provision === "api" && traits.state === "blank");

/** One choice of "Default for new threads' sandboxes". `kind` is what is sent to the server. */
export interface SandboxChoice {
  /** The value of the choice in the page's select. */
  readonly value: string;
  readonly kind: string | null;
  readonly label: string;
}

const DEPLOYMENT_VALUE = "deployment";
const kindValue = (kind: string) => `kind:${kind}`;

const sandboxName = (kinds: ReadonlyArray<MachineKind>, kind: string): string =>
  kind === NO_SANDBOX ? "no sandbox" : (kinds.find((item) => item.id === kind)?.label ?? kind);

/**
 * What a workspace may choose: the deployment's default first, then each kind a thread can be
 * given, then no sandbox at all. The server says what holds and what the deployment's is, not
 * whether the workspace chose: so the deployment's own kind is offered once, as the deployment's.
 */
export function sandboxChoices(
  answer: Pick<MachineKinds, "kinds" | "deploymentDefault">,
): SandboxChoice[] {
  const { kinds, deploymentDefault } = answer;
  return [
    {
      value: DEPLOYMENT_VALUE,
      kind: null,
      label: `The deployment's default (${sandboxName(kinds, deploymentDefault)})`,
    },
    ...kinds
      .filter((kind) => startsForAThread(kind.traits) && kind.id !== deploymentDefault)
      .map((kind) => ({ value: kindValue(kind.id), kind: kind.id, label: kind.label })),
    ...(deploymentDefault === NO_SANDBOX
      ? []
      : [{ value: kindValue(NO_SANDBOX), kind: NO_SANDBOX, label: "No sandbox" }]),
  ];
}

/** The choice that holds now, as the server reports it. */
export function chosenSandbox(
  answer: Pick<MachineKinds, "kinds" | "default" | "deploymentDefault">,
): SandboxChoice {
  const choices = sandboxChoices(answer);
  return (
    choices.find((choice) => choice.kind === answer.default) ??
    (answer.default === answer.deploymentDefault
      ? choices[0]!
      : // A kind the deployment no longer lists: shown by its id, and not offered again.
        { value: kindValue(answer.default), kind: answer.default, label: answer.default })
  );
}

/** A machine's traits as a person would say them (the server's `rules.inWords`). */
export function traitsInWords(traits: ConnectorTraits): string {
  return [
    traits.provision === "api" ? "Made on demand" : "Added by a person",
    traits.lifecycle === "managed"
      ? "started and stopped by Do Code"
      : "online when its owner has it on",
    traits.state === "blank" ? "starts empty" : "has someone's things on it",
    traits.transport === "link" ? "reached through its daemon" : "reached through its provider",
  ].join(", ");
}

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

export function workspaceNameOf(
  workspaces: ReadonlyArray<WorkspaceSummary>,
  workspaceId: string,
): string {
  const workspace = workspaces.find((item) => item.id === workspaceId);
  return workspace === undefined ? "a workspace you have left" : workspaceLabel(workspace);
}

/** What a name becomes on the server: lowercase letters, digits and hyphens. */
export const MACHINE_NAME_HINT = "Lowercase letters, digits and hyphens, 40 at most.";
