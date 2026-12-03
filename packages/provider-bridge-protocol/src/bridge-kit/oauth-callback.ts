import { BlockList, isIP } from "node:net";
import { MCP_SIGN_IN_CALLBACK_URL_MAX_LENGTH } from "../requests.js";

const loopbackAddresses = new BlockList();
loopbackAddresses.addSubnet("127.0.0.0", 8, "ipv4");
loopbackAddresses.addAddress("::1", "ipv6");

export class OAuthCallbackUrlError extends Error {
  readonly reason: "not-loopback" | "not-this-sign-in";

  constructor(reason: "not-loopback" | "not-this-sign-in") {
    super(
      reason === "not-loopback"
        ? "That address isn't on this computer. Paste the address your browser went to after you approved."
        : "That address isn't from this sign-in. Paste the address your browser went to after you approved.",
    );
    this.name = "OAuthCallbackUrlError";
    this.reason = reason;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[(.*)\]$/u, "$1");
  if (normalized === "localhost") {
    return true;
  }
  const version = isIP(normalized);
  return version === 0
    ? false
    : loopbackAddresses.check(normalized, version === 4 ? "ipv4" : "ipv6");
}

function parseUrl(value: string, defaultProtocol: string): URL | null {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MCP_SIGN_IN_CALLBACK_URL_MAX_LENGTH
  ) {
    return null;
  }
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//iu.test(trimmed)
    ? trimmed
    : `${defaultProtocol}//${trimmed}`;
  return URL.canParse(withProtocol) ? new URL(withProtocol) : null;
}

export interface OAuthSignInTarget {
  redirectUri: string;
  state: string;
}

export function readOAuthSignInTarget(
  authorizationUrl: string,
): OAuthSignInTarget | null {
  if (!URL.canParse(authorizationUrl)) {
    return null;
  }
  const url = new URL(authorizationUrl);
  const redirectUris = url.searchParams.getAll("redirect_uri");
  const states = url.searchParams.getAll("state");
  const redirectUri = redirectUris[0];
  const state = states[0];
  if (
    redirectUris.length !== 1 ||
    states.length !== 1 ||
    redirectUri === undefined ||
    state === undefined ||
    redirectUri.length === 0 ||
    state.length === 0
  ) {
    return null;
  }
  return { redirectUri, state };
}

export function validateLoopbackOAuthCallbackUrl(args: {
  value: string;
  target: OAuthSignInTarget;
}): URL {
  if (!URL.canParse(args.target.redirectUri)) {
    throw new OAuthCallbackUrlError("not-this-sign-in");
  }
  const expected = new URL(args.target.redirectUri);
  if (expected.protocol !== "http:" && expected.protocol !== "https:") {
    throw new OAuthCallbackUrlError("not-this-sign-in");
  }
  const callback = parseUrl(args.value, expected.protocol);
  if (callback === null) {
    throw new OAuthCallbackUrlError("not-this-sign-in");
  }
  if (!isLoopbackHostname(callback.hostname)) {
    throw new OAuthCallbackUrlError("not-loopback");
  }
  const states = callback.searchParams.getAll("state");
  const codes = callback.searchParams.getAll("code");
  const errors = callback.searchParams.getAll("error");
  const carriesOneOutcome =
    (codes.length === 1 && codes[0] !== "" && errors.length === 0) ||
    (errors.length === 1 && errors[0] !== "" && codes.length === 0);
  if (
    callback.protocol !== expected.protocol ||
    callback.hostname !== expected.hostname ||
    callback.port !== expected.port ||
    callback.pathname !== expected.pathname ||
    callback.username !== "" ||
    callback.password !== "" ||
    callback.hash !== "" ||
    states.length !== 1 ||
    states[0] !== args.target.state ||
    !carriesOneOutcome
  ) {
    throw new OAuthCallbackUrlError("not-this-sign-in");
  }
  return callback;
}
