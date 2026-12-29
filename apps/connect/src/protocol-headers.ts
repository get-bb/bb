export const TUNNEL_TARGET_HEADER = "x-bb-tunnel-target";
export const MACHINE_CREDENTIAL_HEADER = "x-bb-connect-machine";
/** The server trusts these from the tunnel, so a visitor's own are removed. */
export const GATE_HEADER_PREFIX = "x-bb-gate-";
export const GATE_AUTH_HEADER = "x-bb-gate-auth";
/** Whose account it is, for everyone but the owner. */
export const GATE_ACCOUNT_ID_HEADER = "x-bb-gate-account-id";
export const GATE_ACCOUNT_NAME_HEADER = "x-bb-gate-account-name";
/** In a response: the account of this request just used an invite. */
export const GATE_JOINED_HEADER = "x-bb-gate-joined";
export const GATE_MACHINE_ID_HEADER = "x-bb-gate-machine-id";
export const GATE_OWNER_HEADER = "x-bb-gate-owner";
export const RELAY_HEADER = "x-bb-relay";
export const RELAY_METHOD_HEADER = "x-bb-relay-method";
export const RELAY_HAS_BODY_HEADER = "x-bb-relay-has-body";
export const RELAY_CONTENT_LENGTH_HEADER = "x-bb-relay-content-length";

export const HOP_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "expect",
  "host",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  TUNNEL_TARGET_HEADER,
  GATE_OWNER_HEADER,
  RELAY_HEADER,
  RELAY_METHOD_HEADER,
  RELAY_HAS_BODY_HEADER,
  RELAY_CONTENT_LENGTH_HEADER,
]);
