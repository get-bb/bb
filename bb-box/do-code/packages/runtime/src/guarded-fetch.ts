import { type LookupAddress, lookup as systemLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { Agent } from "undici";

const MAX_REDIRECTS = 5;

/** `fetch`, as far as the guard needs it. */
export type Fetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

/** An address a host name resolves to, as `dns.lookup` gives it. */
export type ResolvedAddress = {
  readonly address: string;
  readonly family: number;
};

export type GuardOptions = {
  /** Also allow plain http, to public hosts. For an agent's own requests, not for credentials. */
  readonly allowHttp?: boolean;
  /**
   * Look host names up here instead of with the system's resolver: for tests, which give a name
   * an address of their own rather than ask public DNS.
   */
  readonly lookup?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
};

/** Thrown for an address the server refuses to call on a user's or an agent's word. */
export class BlockedAddressError extends Error {}

function privateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  )
    return false;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

/**
 * Whether `hostname` names this machine or a private network: loopback, link-local (where cloud
 * metadata services live), the private ranges, and names that only resolve inside a network.
 * It judges the name as written; what a public name resolves to is judged where `guardedFetch`
 * connects.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) {
    const address = host.slice(1, -1);
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
    if (mapped) return privateIpv4(mapped[1]!);
    // Loopback, unspecified, IPv4-mapped in hex, unique local (fc00::/7), link-local (fe80::/10).
    return (
      address === "::1" ||
      address === "::" ||
      address.startsWith("::ffff:") ||
      /^f[cd]/.test(address) ||
      /^fe[89ab]/.test(address)
    );
  }
  if (/^[\d.]+$/.test(host)) return privateIpv4(host);
  return (
    host === "localhost" ||
    !host.includes(".") ||
    /\.(localhost|local|internal|lan|home|corp|intranet)$/.test(host)
  );
}

/** Reject an address the server may not call for someone; returns it parsed otherwise. */
export function checkAddress(
  input: string | URL,
  allowPrivate: boolean,
  options: GuardOptions = {},
): URL {
  const url = new URL(String(input));
  if (allowPrivate) {
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new BlockedAddressError(
        `${url.protocol} addresses are not supported.`,
      );
    return url;
  }
  if (
    url.protocol !== "https:" &&
    !(options.allowHttp === true && url.protocol === "http:")
  ) {
    throw new BlockedAddressError(
      options.allowHttp === true
        ? `${url.protocol} addresses are not supported.`
        : "The address must start with https://.",
    );
  }
  if (isPrivateHost(url.hostname))
    throw new BlockedAddressError(
      `${url.hostname} is on a private network, which this server does not connect to.`,
    );
  return url;
}

function privateAddress(address: string): boolean {
  return isPrivateHost(address.includes(":") ? `[${address}]` : address);
}

/**
 * A `lookup` for the sockets the guard's requests are made on. A name is judged by the addresses
 * it resolves to, at the moment the connection is made and for the connection that is made: a
 * public name that points at loopback or a private network (`127.0.0.1.nip.io`) is refused, and
 * a name that changes its answer between a check and the connection gains nothing, since there is
 * no earlier check to pass. An address written as such never comes here; `checkAddress` judged it.
 */
function refusingLookup(
  lookup: (hostname: string) => Promise<readonly ResolvedAddress[]>,
): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname).then(
      (found) => {
        const inside = found.find((entry) => privateAddress(entry.address));
        if (inside !== undefined) {
          callback(
            new BlockedAddressError(
              `${hostname} points at a private network (${inside.address}), which this server does not connect to.`,
            ),
            "",
          );
          return;
        }
        const family = options.family;
        const usable: LookupAddress[] = found
          .filter(
            (entry) =>
              family === undefined ||
              family === 0 ||
              entry.family ===
                (family === "IPv4" ? 4 : family === "IPv6" ? 6 : family),
          )
          .map((entry) => ({ address: entry.address, family: entry.family }));
        const first = usable[0];
        if (first === undefined) {
          const error: NodeJS.ErrnoException = new Error(
            `${hostname} has no address.`,
          );
          error.code = "ENOTFOUND";
          callback(error, "");
        } else if (options.all === true) {
          callback(null, usable);
        } else {
          callback(null, first.address, first.family);
        }
      },
      (error: NodeJS.ErrnoException) => callback(error, ""),
    );
  };
}

function lookUp(hostname: string): Promise<readonly ResolvedAddress[]> {
  return new Promise((resolve, reject) => {
    systemLookup(hostname, { all: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    );
  });
}

let systemAgent: Agent | undefined;

/** The connections the guard's requests go over: each one checked where it is made. */
function agentFor(options: GuardOptions): Agent {
  if (options.lookup !== undefined)
    return new Agent({ connect: { lookup: refusingLookup(options.lookup) } });
  systemAgent ??= new Agent({ connect: { lookup: refusingLookup(lookUp) } });
  return systemAgent;
}

/** What a refusal at the connection was, rather than the runtime's "fetch failed". */
function refusalIn(error: unknown): BlockedAddressError | undefined {
  for (
    let cause = error, depth = 0;
    cause instanceof Error && depth < 4;
    depth++
  ) {
    if (cause instanceof BlockedAddressError) return cause;
    cause = cause.cause;
  }
  return undefined;
}

/**
 * `fetch` for addresses that come from a user or from the agent: connectors, skills installed
 * from a URL, and what an agent fetches from the built-in computer. The server makes these calls
 * from inside its own network, so every request, including each redirect and every address a
 * service's sign-in metadata points to, is checked against the same rule instead of trusting the
 * first address alone. A name is checked by what it resolves to where the connection is made
 * (the request carries a dispatcher whose lookup refuses private addresses), so the address
 * checked is the address used.
 */
export function guardedFetch(
  inner: Fetch,
  allowPrivate: boolean,
  options: GuardOptions = {},
): Fetch {
  if (allowPrivate) return inner;
  const dispatcher = agentFor(options);
  const send = async (url: URL, request: RequestInit): Promise<Response> => {
    try {
      return await inner(url, { ...request, dispatcher } as RequestInit);
    } catch (error) {
      throw refusalIn(error) ?? error;
    }
  };
  return async (input, init) => {
    let url = checkAddress(input, false, options);
    let request: RequestInit = { ...init, redirect: "manual" };
    for (let hop = 0; ; hop++) {
      const response = await send(url, request);
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || location === null)
        return response;
      // The caller asked to see redirects for itself; it will come back here for the next hop.
      if (init?.redirect === "manual") return response;
      if (hop === MAX_REDIRECTS)
        throw new BlockedAddressError("Too many redirects.");
      await response.body?.cancel().catch(() => {});
      url = checkAddress(new URL(location, url), false, options);
      // 307 and 308 repeat the request; the others turn into a plain GET, as browsers do.
      if (response.status !== 307 && response.status !== 308) {
        const headers = new Headers(request.headers);
        headers.delete("content-type");
        request = { ...request, method: "GET", body: undefined, headers };
      }
    }
  };
}
