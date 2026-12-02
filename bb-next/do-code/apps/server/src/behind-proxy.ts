// What a server behind a proxy and a cache has to get right: who a request is from, and what
// of its answers a cache between it and the browser may keep.

/** The headers a proxy says a client's address in. From anyone else they are a claim. */
const ADDRESS_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "forwarded",
];

const plain = (address: string) => address.trim().replace(/^::ffff:/, "");

/** The proxies this server is behind (`DOCODE_TRUSTED_PROXIES`): addresses, separated by commas. */
export function trustedProxies(value: string | undefined): ReadonlySet<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map(plain)
      .filter((address) => address !== ""),
  );
}

/**
 * Make a request's headers say where it came from, truthfully.
 *
 * The rate limit of sign-in counts by `x-forwarded-for`. From a proxy this server was told of,
 * that header is the proxy's word and is kept. From anyone else it is whatever the client
 * typed, and one who changed it with every try would never be counted: it is replaced by the
 * address the connection came from, and the other headers of its kind are dropped.
 */
export function sayClientAddress(
  headers: Headers,
  peer: string | undefined,
  trusted: ReadonlySet<string>,
): void {
  const from = peer === undefined ? undefined : plain(peer);
  if (from !== undefined && trusted.has(from)) {
    if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", from);
    return;
  }
  for (const name of ADDRESS_HEADERS) headers.delete(name);
  if (from !== undefined) headers.set("x-forwarded-for", from);
}

/**
 * What the API, the daemon and the sign-in pages say of caching: nothing a cache shared between
 * people may keep. An answer that says nothing, or that a shared cache could keep (`public`,
 * or a bare `no-cache`, which lets one store and ask again), is `no-store`. One that is already
 * private to its reader is left as it is.
 */
export function unshared(cacheControl: string | null): string {
  if (cacheControl === null) return "no-store";
  const said = cacheControl.toLowerCase();
  return said.includes("no-store") || said.includes("private") ? cacheControl : "no-store";
}
