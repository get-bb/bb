import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { SignInError } from "./errors.js";

export type AddressKind = "public" | "loopback" | "private" | "blocked";

export type Resolve = (hostname: string) => Promise<string[]>;

const RESPONSE_MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function classifyV4(address: string): AddressKind {
  const [a = 0, b = 0] = address.split(".").map(Number);
  if (a === 127) return "loopback";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
    return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  if (a === 0 || a === 169 || a >= 224) return "blocked";
  return "public";
}

function parseV6Groups(segment: string): number[] {
  if (segment === "") return [];
  const groups: number[] = [];
  for (const part of segment.split(":")) {
    if (part.includes(".")) {
      const [a = 0, b = 0, c = 0, d = 0] = part.split(".").map(Number);
      groups.push((a << 8) | b, (c << 8) | d);
    } else {
      groups.push(Number.parseInt(part, 16));
    }
  }
  return groups;
}

function parseV6(address: string): number[] {
  const noZone = address.split("%", 1)[0] ?? address;
  const doubleColon = noZone.indexOf("::");
  if (doubleColon === -1) return parseV6Groups(noZone);
  const head = parseV6Groups(noZone.slice(0, doubleColon));
  const tail = parseV6Groups(noZone.slice(doubleColon + 2));
  const missing = 8 - head.length - tail.length;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function v4FromGroups(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function classifyV6(address: string): AddressKind {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] =
    parseV6(address);
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0) {
    if (g4 === 0 && g5 === 0) {
      if (g6 === 0 && g7 === 0) return "blocked";
      if (g6 === 0 && g7 === 1) return "loopback";
      return classifyV4(v4FromGroups(g6, g7));
    }
    if ((g4 === 0 && g5 === 0xffff) || (g4 === 0xffff && g5 === 0)) {
      return classifyV4(v4FromGroups(g6, g7));
    }
  }
  if (
    g0 === 0xfd00 &&
    g1 === 0x0ec2 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 0x0254
  ) {
    return "blocked";
  }
  if (g0 >= 0xfe00) return "blocked";
  if (g0 >= 0xfc00) return "private";
  return "public";
}

export function classifyAddress(address: string): AddressKind {
  const bare = address.replace(/^\[|\]$/gu, "").toLowerCase();
  if (isIP(bare) === 4) return classifyV4(bare);
  if (isIP(bare) !== 6) return "blocked";
  return classifyV6(bare);
}

export const systemResolve: Resolve = async (hostname) =>
  (await lookup(hostname, { all: true })).map((entry) => entry.address);

export async function addressKind(
  hostname: string,
  resolve: Resolve,
): Promise<AddressKind> {
  const bare = hostname.replace(/^\[|\]$/gu, "");
  if (isIP(bare) !== 0) return classifyAddress(bare);
  if (bare === "localhost" || bare.endsWith(".localhost")) return "loopback";
  const kinds = (await resolve(bare)).map(classifyAddress);
  if (kinds.length === 0 || kinds.includes("blocked")) return "blocked";
  if (kinds.includes("loopback")) return "loopback";
  return kinds.includes("private") ? "private" : "public";
}

function capped(response: Response): Response {
  if (response.body === null) return response;
  let seen = 0;
  const limited = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > RESPONSE_MAX_BYTES) {
          controller.error(
            new SignInError(
              "unsafe_server",
              "the authorization server sent more than bb accepts",
            ),
          );
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(limited, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export interface AddressGuard {
  check(url: URL): Promise<void>;
  fetch: typeof fetch;
}

export function createAddressGuard(input: {
  serverUrl: string;
  fetch: typeof fetch;
  resolve: Resolve;
}): AddressGuard {
  let serverKind: Promise<AddressKind> | null = null;
  const check = async (url: URL): Promise<void> => {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new SignInError(
        "unsafe_server",
        `bb does not open ${url.protocol} addresses`,
      );
    }
    if (url.username !== "" || url.password !== "") {
      throw new SignInError(
        "unsafe_server",
        "bb does not open addresses that carry credentials",
      );
    }
    serverKind ??= addressKind(
      new URL(input.serverUrl).hostname,
      input.resolve,
    );
    const [target, server] = await Promise.all([
      addressKind(url.hostname, input.resolve),
      serverKind,
    ]);
    if (target === "blocked" || (target !== "public" && server === "public")) {
      throw new SignInError(
        "unsafe_server",
        `the server points bb at ${url.host}, which is not a public address`,
      );
    }
    if (url.protocol === "http:" && target === "public") {
      throw new SignInError(
        "unsafe_server",
        `the server points bb at ${url.origin}, which is not https`,
      );
    }
  };
  return {
    check,
    async fetch(resource, init) {
      await check(
        new URL(resource instanceof Request ? resource.url : String(resource)),
      );
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const response = await input.fetch(resource, {
        ...init,
        redirect: init?.redirect ?? "manual",
        signal:
          init?.signal == null
            ? timeout
            : AbortSignal.any([init.signal, timeout]),
      });
      return capped(response);
    },
  };
}
