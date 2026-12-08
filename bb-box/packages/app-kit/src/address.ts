/**
 * Who connected to the platform, as an open route is told it (docs/protocol/3-live.md, "Open
 * routes"), and the key the platform's own limits count an address under. Plain TypeScript with
 * no dependency, for a backend and for the platform alike.
 */
import type { IncomingHttpHeaders } from "node:http";
import { isIPv4, isIPv6 } from "node:net";

/** The header the platform tells an open route who connected in; set only by the platform. */
export const remoteAddressHeader = "bb-remote-address";

/**
 * Who connected to the platform for this request of an open route: the connection's address,
 * or behind a proxy the platform is told to trust (`BB_BOX_TRUST_PROXY`), the address that proxy
 * saw. The platform sets it on every open route's request and removes the caller's own, so it
 * can be trusted as far as the platform's setup can. Undefined on any other route. To bound what
 * one caller may do, count by `addressKey(address)`, as the platform's own limits do.
 */
export const remoteAddress = (request: {
  readonly headers: IncomingHttpHeaders;
}): string | undefined => {
  const value = request.headers[remoteAddressHeader];
  return typeof value === "string" && value !== "" ? value : undefined;
};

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
          const [a, b, c, d] = group.split(".").map(Number) as [
            number,
            number,
            number,
            number,
          ];
          return [(a << 8) | b, (c << 8) | d];
        });
  const front = groupsOf(halves[0]!);
  const back = halves.length === 2 ? groupsOf(halves[1]!) : [];
  return [
    ...front,
    ...Array<number>(8 - front.length - back.length).fill(0),
    ...back,
  ];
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
  if (
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === 0xffff
  ) {
    return [
      groups[6]! >> 8,
      groups[6]! & 255,
      groups[7]! >> 8,
      groups[7]! & 255,
    ].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
};
