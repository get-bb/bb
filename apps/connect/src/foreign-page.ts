import {
  RESERVED_HANDLES,
  parseVisitorHost,
  type ConnectDb,
} from "@bb/connect-db";
import { resolveLabel } from "./session.js";

/**
 * Whether a page of somebody else's server sent this request. All servers
 * share one sign-in cookie, so the browser adds it to such a request too, and
 * an app on a shared port may not look at where a request comes from.
 */
export async function isFromForeignPage(
  request: Request,
  args: {
    ownOrigin: string;
    ownerUserId: string;
    baseDomain: string;
    db: ConnectDb;
  },
): Promise<boolean> {
  const origin = request.headers.get("origin");
  if (origin === null || origin === args.ownOrigin) return false;
  // A page can hide its address, but not that it is on another subdomain.
  if (origin === "null")
    return request.headers.get("sec-fetch-site") === "same-site";
  if (!URL.canParse(origin)) return true;
  const { hostname } = new URL(origin);
  if (!hostname.endsWith(`.${args.baseDomain}`)) return false;
  const page = parseVisitorHost(hostname, args.baseDomain);
  if (page === null) return true;
  if (RESERVED_HANDLES.has(page.handle)) return false;
  const resolved = await resolveLabel(page.handle, args.db);
  return resolved?.userId !== args.ownerUserId;
}
