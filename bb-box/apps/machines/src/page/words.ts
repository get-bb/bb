/**
 * How Machines' page says a computer to a person: the words Do Code's Computers page had
 * (do-code/apps/web, MachinesModel.ts there), on Machines' own shape of a computer.
 */
import type { OutputOf } from "@bb-box/app-kit";
import type { MachinesApi } from "../api.ts";
import { pairingCode } from "../code.ts";

export type Machine = OutputOf<MachinesApi, "get">;
export type Pairing = OutputOf<MachinesApi, "pairing.get">;
export type Member = { readonly id: string; readonly name: string };

/** What a thread does on a computer, said once at the top of the page. */
export const RUNS_AS =
  "A thread runs commands on a computer as the user its program was started by, and can read and change whatever that user can. Sharing a computer shares what is on it.";

/** Said of the server's own computer where this server is set to run no commands there. */
export const TURNED_OFF =
  "This server is set to run no commands on its own computer (BB_MACHINES_SERVER_COMPUTER=0), so nothing runs here.";

/** What a name becomes in Machines: lowercase letters, digits and hyphens. */
export const NAME_HINT = "Lowercase letters, digits and hyphens, 40 at most.";

/** `darwin` is macOS to a person. */
export function platformLabel(platform: string): string {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform;
}

/** Where a computer is: its system and its home folder; null before it has connected once. */
export const whereInWords = (machine: Machine): string | null =>
  machine.platform === null || machine.home === null
    ? null
    : `${platformLabel(machine.platform)}, home ${machine.home}`;

/** The day it was paired, as a person reads a date. */
export const addedOn = (createdAt: number): string =>
  new Date(createdAt).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

/**
 * How a computer came to be here: the day it was paired, or for the server's own, which nobody
 * paired (Machines enrolls it as bb box starts), what it is.
 */
export const cameInWords = (
  machine: Pick<Machine, "server" | "createdAt">,
): string =>
  machine.server
    ? "The computer bb box runs on"
    : `Paired on ${addedOn(machine.createdAt)}`;

/** What its daemon said it can do, as one line; null before it has connected once. */
export function capabilitiesInWords(machine: Machine): string | null {
  if (machine.home === null) return null;
  const has = [
    machine.capabilities.jobs ? "real programs" : null,
    machine.capabilities.terminals ? "a terminal" : null,
  ].filter((item) => item !== null);
  return has.length === 0
    ? "It reported no programs or terminal."
    : `Has ${has.join(" and ")}.`;
}

/** A member's name, or what is said of one who has left. */
export const nameOf = (
  members: ReadonlyArray<Member>,
  id: string | undefined,
): string =>
  members.find((member) => member.id === id)?.name ?? "Someone no longer here";

/**
 * Who may use a computer besides whoever it belongs to, in a few words: everyone, one member by
 * name, two, or how many; null when nobody else may.
 */
export function sharedInWords(
  machine: Machine,
  members: ReadonlyArray<Member>,
): string | null {
  if (machine.shared) return "Shared with everyone";
  const some = machine.sharedWith.map((id) => nameOf(members, id));
  if (some.length === 0) return null;
  if (some.length === 1) return `Shared with ${some[0]}`;
  if (some.length === 2) return `Shared with ${some[0]} and ${some[1]}`;
  return `Shared with ${some.length} people`;
}

/** The code of `/pair?code=…`, or null when the address has none. */
export function pairingCodeOf(address: string): string | null {
  const query = address.split("?")[1]?.split("#")[0] ?? "";
  const code = new URLSearchParams(query).get("code")?.trim() ?? "";
  return code.length === 0 ? null : pairingCode(code);
}
