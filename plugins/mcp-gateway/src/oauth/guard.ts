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

export function classifyAddress(address: string): AddressKind {
  const bare = address.replace(/^\[|\]$/gu, "").toLowerCase();
  if (isIP(bare) === 4) return classifyV4(bare);
  if (isIP(bare) !== 6) return "blocked";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(bare);
  if (mapped?.[1] !== undefined) return classifyV4(mapped[1]);
  if (bare === "::1") return "loopback";
  if (bare === "::" || bare === "fd00:ec2::254") return "blocked";
  if (bare.startsWith("fe") || bare.startsWith("ff")) return "blocked";
  if (bare.startsWith("fc") || bare.startsWith("fd")) return "private";
  return "public";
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
        signal: request.signal,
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

export function createAddressGuard(input: {
  serverUrl: string;
  resolve: Resolve;
  fetch?: typeof fetch;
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
      (target.kind !== "public" && server === "public")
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
