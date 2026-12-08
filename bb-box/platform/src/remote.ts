/**
 * Where a request comes from, as every limit of the platform counts it (open routes, docs/protocol/
 * 3-live.md, "Limits"; sign-in attempts) and as an open route is told (`BB-Remote-Address`).
 */
import { isIP } from "node:net";

const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/**
 * The connection's address; or, when a proxy on this machine is in front and the platform is
 * told so (`BB_BOX_TRUST_PROXY`), the last address of `X-Forwarded-For` on a connection from this
 * machine, which is the one that proxy saw. Without the setting the header chooses nothing
 * (anyone on the machine could write it); an entry that is not an address is ignored.
 */
export const remoteAddress = (
  peer: string | undefined,
  forwardedFor: string | undefined,
  trustProxy: boolean,
) => {
  const connection = peer ?? "unknown";
  if (
    !trustProxy ||
    !loopback.includes(connection) ||
    forwardedFor === undefined
  ) {
    return connection;
  }
  const last = forwardedFor.split(",").at(-1)!.trim();
  return isIP(last) === 0 ? connection : last;
};
