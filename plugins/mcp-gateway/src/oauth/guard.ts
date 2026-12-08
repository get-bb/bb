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
