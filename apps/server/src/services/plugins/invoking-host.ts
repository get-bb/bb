import { getNonDestroyedHost, type DbConnection } from "@bb/db";
import type { RequestAccess } from "../../request-access.js";
import { readPrimaryHostIdFromDataDir } from "../hosts/primary-host.js";

export function resolveInvokingHostId(args: {
  access: RequestAccess;
  db: DbConnection;
  dataDir: string;
  reported: unknown;
}): string | null {
  const { access } = args;
  if (access.kind === "machine" && access.via === "host-key") {
    return access.hostId;
  }
  const known = (hostId: unknown): string | null =>
    typeof hostId === "string" && getNonDestroyedHost(args.db, hostId) !== null
      ? hostId
      : null;
  return (
    known(args.reported) ??
    (access.kind === "owner" && access.via === "local"
      ? known(readPrimaryHostIdFromDataDir({ dataDir: args.dataDir }))
      : null)
  );
}
