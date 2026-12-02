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

/**
 * The key an address counts under: an IPv4 address as itself, an IPv6 one as its first four
 * groups, anything else (it should not happen) as itself.
 */
export const addressKey = (address: string) => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped !== null) return mapped[1]!;
  if (isIPv4(address) || !isIPv6(address)) return address;
  const [head = "", tail = ""] = address.toLowerCase().split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === "" ? [] : tail.split(":");
  const groups = address.includes("::")
    ? [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back]
    : front;
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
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
