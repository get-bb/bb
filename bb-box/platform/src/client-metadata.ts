/**
 * Fetching a client's metadata document (OAuth Client ID Metadata Documents,
 * draft-ietf-oauth-client-id-metadata-document, as the MCP authorization specification uses it):
 * an MCP client whose `client_id` is an https address publishes there who it is and where it may
 * be sent back to. The box fetches it when such a client asks for a grant (oauth.ts).
 *
 * The box is on the internet and anyone may name any address, so the fetch is narrow:
 *
 * - https only, on the default port, with no user or password in the address;
 * - only to public addresses: every address the name resolves to that is loopback, private,
 *   link-local, shared, reserved or a documentation range is dropped, and the connection goes
 *   to one that was kept (the check is in the lookup the connection itself uses, so a name that
 *   answers differently the second time is still checked);
 * - no redirect followed, 5 seconds in all, and at most 5 KB read;
 * - no cookie and no credential sent.
 *
 * What a document says is checked in oauth.ts. A fetched document is kept as long as its
 * `Cache-Control: max-age` says, at most an hour (five minutes when it says nothing).
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/** The most a document may be. */
export const maxDocumentBytes = 5 * 1024;
/** How long a fetch may take, in all. */
export const fetchMs = 5000;
/** How long a document is kept when it says nothing, and the longest it is kept. */
const defaultKeepMs = 5 * 60 * 1000;
const maxKeepMs = 60 * 60 * 1000;

/** Addresses a client's document is never fetched from. */
const notPublic = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  notPublic.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  // IPv4 inside IPv6 (translated, 6to4, Teredo; mapped, below): never taken as public here.
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  notPublic.addSubnet(address, prefix, "ipv6");

/** Whether an address is one a document may be fetched from. */
export const isPublicAddress = (address: string) => {
  const family = isIP(address);
  if (family === 0) return false;
  // An IPv4 address written as IPv6 (`::ffff:127.0.0.1`): a BlockList's IPv6 rule for these
  // would match every IPv4 address too, so they are refused here.
  if (
    family === 6 &&
    /^(0{0,4}:){0,5}:?ffff:/i.test(address.replace(/^::/, "0:"))
  )
    return false;
  return !notPublic.check(address, family === 4 ? "ipv4" : "ipv6");
};

/** A name's addresses, the ones that are not public left out; none is an error. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const kept = (addresses as LookupAddress[]).filter((entry) =>
      isPublicAddress(entry.address),
    );
    if (kept.length === 0) {
      return callback(
        Object.assign(new Error(`${hostname} is not a public address.`), {
          code: "ENOTPUBLIC",
        }),
        "",
        4,
      );
    }
    if ((options as { all?: boolean }).all) {
      return (callback as unknown as (e: null, a: LookupAddress[]) => void)(
        null,
        kept,
      );
    }
    callback(null, kept[0]!.address, kept[0]!.family);
  });
};

/** Why an address cannot be a client's id, or undefined when it can. */
export const clientIdProblem = (text: string): string | undefined => {
  if (text.length > 2000) return "is longer than 2000 characters";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "is not an address";
  }
  if (url.protocol !== "https:") return "is not https";
  if (url.username !== "" || url.password !== "")
    return "has a user or password in it";
  if (url.hash !== "" || text.includes("#")) return "has a fragment";
  if (url.port !== "") return "names a port: only the default one is fetched";
  if (url.pathname === "/" || url.pathname === "")
    return "has no path: it must name a document";
  if (/(^|\/)\.\.?(\/|$)/.test(text.slice(url.origin.length)))
    return "has a . or .. segment";
  // As written: an address that a parser would change is not the one the client published.
  if (url.href !== text) return "is not written in its plain form";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0 && !isPublicAddress(host))
    return "is not a public address";
  if (host === "localhost" || host.endsWith(".localhost"))
    return "is not a public address";
  return undefined;
};

export interface Fetched {
  /** The document as JSON. */
  readonly document: unknown;
  /** How long it may be kept. */
  readonly keepMs: number;
}

/** Why a fetch did not give a document: a sentence that names the address. */
export class FetchFailed extends Error {}

const keepFor = (cacheControl: string | undefined) => {
  if (cacheControl === undefined) return defaultKeepMs;
  if (/\b(no-store|no-cache|private)\b/i.test(cacheControl)) return 0;
  const age = /\bmax-age=(\d+)/i.exec(cacheControl)?.[1];
  if (age === undefined) return defaultKeepMs;
  return Math.min(Number(age) * 1000, maxKeepMs);
};

/**
 * Fetches the document at `url` (already checked with `clientIdProblem`). With `standIn` (the
 * tests' entry point only), the same path is fetched from there over plain http instead, its
 * host first: `<standIn>/<host><path>`.
 */
export const fetchClientMetadata = (url: URL, standIn?: string) =>
  new Promise<Fetched>((resolve, reject) => {
    const fail = (why: string) =>
      reject(new FetchFailed(`The client's document at ${url.href} ${why}.`));
    const options = {
      method: "GET",
      headers: { accept: "application/json", "user-agent": "bb-box" },
      timeout: fetchMs,
    };
    const answered = (response: IncomingMessage) => {
      if (response.statusCode !== 200) {
        response.resume();
        return fail(
          response.statusCode !== undefined &&
            response.statusCode >= 300 &&
            response.statusCode < 400
            ? "answered with a redirect, which is not followed"
            : `answered ${response.statusCode}`,
        );
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxDocumentBytes) {
          request.destroy();
          return fail(`is larger than ${maxDocumentBytes / 1024} KB`);
        }
        chunks.push(chunk);
      });
      response.on("error", () => fail("could not be read"));
      response.on("end", () => {
        if (size > maxDocumentBytes) return;
        let document: unknown;
        try {
          document = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return fail("is not JSON");
        }
        const cacheControl = response.headers["cache-control"];
        resolve({
          document,
          keepMs: keepFor(
            Array.isArray(cacheControl) ? cacheControl.join(",") : cacheControl,
          ),
        });
      });
    };
    const request =
      standIn === undefined
        ? httpsRequest(url, { ...options, lookup: publicLookup }, answered)
        : httpRequest(
            `${standIn}/${url.host}${url.pathname}${url.search}`,
            options,
            answered,
          );
    // In all, not only while waiting for a byte: a slow trickle is cut off too.
    const timer = setTimeout(() => {
      request.destroy();
      fail(`did not arrive within ${fetchMs / 1000} seconds`);
    }, fetchMs);
    request.on("close", () => clearTimeout(timer));
    request.on("timeout", () => {
      request.destroy();
      fail(`did not arrive within ${fetchMs / 1000} seconds`);
    });
    request.on("error", (error: NodeJS.ErrnoException) =>
      fail(
        error.code === "ENOTPUBLIC"
          ? "is not on a public address"
          : `could not be fetched (${error.code ?? error.message})`,
      ),
    );
    request.end();
  });
