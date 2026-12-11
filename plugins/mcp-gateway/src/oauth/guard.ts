import { lookup } from "node:dns/promises";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { SignInError } from "./errors.js";

export type AddressKind = "public" | "loopback" | "private" | "blocked";

export type Resolve = (hostname: string) => Promise<string[]>;

const RESPONSE_MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const IDLE_SOCKET_MS = 5_000;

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

async function resolveTarget(
  hostname: string,
  resolve: Resolve,
): Promise<{ kind: AddressKind; addresses: string[] }> {
  const bare = hostname.replace(/^\[|\]$/gu, "");
  if (isIP(bare) !== 0) {
    return { kind: classifyAddress(bare), addresses: [bare] };
  }
  if (bare === "localhost" || bare.endsWith(".localhost")) {
    return { kind: "loopback", addresses: ["127.0.0.1", "::1"] };
  }
  const addresses = await resolve(bare);
  const kinds = addresses.map(classifyAddress);
  if (kinds.length === 0 || kinds.includes("blocked")) {
    return { kind: "blocked", addresses };
  }
  if (kinds.includes("loopback")) {
    return { kind: "loopback", addresses };
  }
  return {
    kind: kinds.includes("private") ? "private" : "public",
    addresses,
  };
}

export async function addressKind(
  hostname: string,
  resolve: Resolve,
): Promise<AddressKind> {
  return (await resolveTarget(hostname, resolve)).kind;
}

function pinnedLookup(addresses: string[]): LookupFunction {
  return (_hostname, options, callback) => {
    const family = typeof options === "object" ? options.family : options;
    const all = typeof options === "object" && options.all === true;
    const filtered =
      family === 4 || family === 6
        ? addresses.filter((address) => isIP(address) === family)
        : addresses;
    const first = filtered[0];
    if (first === undefined) {
      callback(new Error("no address for requested family"), "", 0);
      return;
    }
    if (all) {
      callback(
        null,
        filtered.map((address) => ({
          address,
          family: isIP(address) === 6 ? 6 : 4,
        })),
      );
      return;
    }
    callback(null, first, isIP(first) === 6 ? 6 : 4);
  };
}

interface Agents {
  "http:": HttpAgent;
  "https:": HttpsAgent;
}

function headersOf(incoming: IncomingMessage): Headers {
  const headers = new Headers();
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    const name = incoming.rawHeaders[index];
    const value = incoming.rawHeaders[index + 1];
    if (name !== undefined && value !== undefined) headers.append(name, value);
  }
  return headers;
}

function bodyOf(incoming: IncomingMessage): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let settled = false;
      incoming.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      incoming.on("end", () => {
        settled = true;
        controller.close();
      });
      incoming.on("error", (error) => {
        settled = true;
        controller.error(error);
      });
      incoming.on("close", () => {
        if (!settled) {
          settled = true;
          controller.error(new Error("the server closed the connection"));
        }
      });
    },
    cancel() {
      incoming.destroy();
    },
  });
}

async function pinnedFetch(
  url: URL,
  addresses: string[],
  agents: Agents,
  resource: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
): Promise<Response> {
  const request = new Request(resource, init);
  const headers: Record<string, string> = {};
  for (const [key, value] of request.headers.entries()) {
    headers[key] = value;
  }
  const body =
    request.body === null ? null : Buffer.from(await request.arrayBuffer());
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const agent = url.protocol === "https:" ? agents["https:"] : agents["http:"];

  return new Promise<Response>((resolve, reject) => {
    const outgoing = send(
      url,
      {
        method: request.method,
        headers,
        agent,
        lookup: pinnedLookup(addresses),
        signal: callerSignal(resource, init) ?? request.signal,
      },
      (incoming) => {
        const status = incoming.statusCode ?? 0;
        const noBody =
          status === 204 ||
          status === 205 ||
          status === 304 ||
          request.method === "HEAD";
        try {
          resolve(
            new Response(noBody ? null : bodyOf(incoming), {
              status,
              statusText: incoming.statusMessage,
              headers: headersOf(incoming),
            }),
          );
        } catch (error) {
          incoming.destroy();
          reject(error);
          return;
        }
        if (noBody) incoming.resume();
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body ?? undefined);
  });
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
  send: typeof fetch;
  fetch: typeof fetch;
}

interface Target {
  kind: AddressKind;
  addresses: string[];
}

const urlOf = (resource: Parameters<typeof fetch>[0]): URL =>
  new URL(resource instanceof Request ? resource.url : String(resource));

function callerSignal(
  resource: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
): AbortSignal | undefined {
  if (init?.signal != null) return init.signal;
  return resource instanceof Request ? resource.signal : undefined;
}

export function createAddressGuard(input: {
  serverUrl: string;
  resolve: Resolve;
  fetch?: typeof fetch;
  publicOnly?: boolean;
}): AddressGuard {
  let serverKind: Promise<AddressKind> | null = null;
  let agents: Agents | null = null;
  const admit = async (url: URL): Promise<Target> => {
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
      resolveTarget(url.hostname, input.resolve),
      serverKind,
    ]);
    if (
      target.kind === "blocked" ||
      (target.kind !== "public" &&
        (server === "public" || input.publicOnly === true))
    ) {
      throw new SignInError(
        "unsafe_server",
        `the server points bb at ${url.host}, which is not a public address`,
      );
    }
    return target;
  };
  const requireHttps = (url: URL, target: Target): void => {
    if (url.protocol === "http:" && target.kind === "public") {
      throw new SignInError(
        "unsafe_server",
        `the server points bb at ${url.origin}, which is not https`,
      );
    }
  };
  const deliver = (
    url: URL,
    target: Target,
    resource: Parameters<typeof fetch>[0],
    init: RequestInit | undefined,
  ): Promise<Response> => {
    if (input.fetch !== undefined) {
      return input.fetch(resource, { ...init, redirect: "manual" });
    }
    agents ??= {
      "http:": new HttpAgent({ keepAlive: true, timeout: IDLE_SOCKET_MS }),
      "https:": new HttpsAgent({ keepAlive: true, timeout: IDLE_SOCKET_MS }),
    };
    return pinnedFetch(url, target.addresses, agents, resource, init);
  };
  return {
    async check(url) {
      requireHttps(url, await admit(url));
    },
    async send(resource, init) {
      const url = urlOf(resource);
      return deliver(url, await admit(url), resource, init);
    },
    async fetch(resource, init) {
      const url = urlOf(resource);
      const target = await admit(url);
      requireHttps(url, target);
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const signal =
        init?.signal == null
          ? timeout
          : AbortSignal.any([init.signal, timeout]);
      return capped(await deliver(url, target, resource, { ...init, signal }));
    },
  };
}
