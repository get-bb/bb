/**
 * What callers of open routes may do (docs/protocol/3-live.md, "Open routes"): each remote
 * address has a number of requests open at once and a burst of requests, refilled over time;
 * across every address there is a number open at once, and a number of addresses remembered.
 * An IPv6 address counts as its /64, the block one subscriber is usually given.
 */
import { isIPv4, isIPv6 } from "node:net";

export interface Caps {
  /** Requests and WebSockets one address may hold open at once. */
  readonly perAddress: number;
  /** Requests one address may make in a burst... */
  readonly burst: number;
  /** ...refilled at this many a second. */
  readonly refillPerSecond: number;
  /** Requests and WebSockets open at once, from every address together. */
  readonly total: number;
  /** Addresses remembered at once; a quiet one is forgotten to make room. */
  readonly addresses: number;
}

interface Entry {
  open: number;
  tokens: number;
  at: number;
}

/** An IPv6 address as its eight 16-bit groups, or undefined. */
const ipv6Groups = (address: string): number[] | undefined => {
  // A zone (`%eth0`) says where the address is reached from, not which it is.
  const bare = address.split("%")[0]!;
  if (!isIPv6(bare)) return undefined;
  const halves = bare.toLowerCase().split("::");
  const groupsOf = (part: string) =>
    part === ""
      ? []
      : part.split(":").flatMap((group) => {
          // A dotted IPv4 tail is the last two groups.
          if (!group.includes(".")) return [parseInt(group, 16)];
          const [a, b, c, d] = group.split(".").map(Number) as [number, number, number, number];
          return [(a << 8) | b, (c << 8) | d];
        });
  const front = groupsOf(halves[0]!);
  const back = halves.length === 2 ? groupsOf(halves[1]!) : [];
  return [...front, ...Array<number>(8 - front.length - back.length).fill(0), ...back];
};

/**
 * The key an address counts under: an IPv4 address as itself, also when it is mapped into IPv6
 * (`::ffff:192.0.2.7`, however written); another IPv6 address as its first four groups, from
 * its eight in binary, so that every way of writing it counts the same; anything else (it should
 * not happen) as itself.
 */
export const addressKey = (address: string) => {
  if (isIPv4(address)) return address;
  const groups = ipv6Groups(address);
  if (groups === undefined) return address;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
};

export const openLimits = (caps: Caps, now: () => number = Date.now) => {
  const table = new Map<string, Entry>();
  let open = 0;
  /** Forgets addresses that hold nothing open and have their whole burst back. */
  const forgetQuiet = () => {
    const full = now() - (caps.burst / caps.refillPerSecond) * 1000;
    for (const [key, entry] of table) {
      if (entry.open === 0 && entry.at < full) table.delete(key);
    }
  };
  return {
    /**
     * Takes one request from the address's allowance: a function that gives its place back
     * (safe to call twice), or undefined if the address or everyone together has no room.
     */
    admit: (address: string): (() => void) | undefined => {
      if (open >= caps.total) return undefined;
      const key = addressKey(address);
      const at = now();
      let entry = table.get(key);
      if (entry === undefined) {
        if (table.size >= caps.addresses) forgetQuiet();
        if (table.size >= caps.addresses) return undefined;
        entry = { open: 0, tokens: caps.burst, at };
        table.set(key, entry);
      }
      entry.tokens = Math.min(
        caps.burst,
        entry.tokens + ((at - entry.at) / 1000) * caps.refillPerSecond,
      );
      entry.at = at;
      if (entry.open >= caps.perAddress || entry.tokens < 1) return undefined;
      entry.tokens -= 1;
      entry.open += 1;
      open += 1;
      const held = entry;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held.open -= 1;
        open -= 1;
      };
    },
    sweep: forgetQuiet,
    /** How many addresses are remembered and how much is open, for tests. */
    held: () => ({ addresses: table.size, open }),
  };
};
