import { eq } from "drizzle-orm";
import { prepareCachedQuery, type DbQueryConnection } from "../connection.js";
import { users } from "../schema.js";

const prepareGetOwnerUserId = (db: DbQueryConnection) =>
  db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.isOwner, true))
    .limit(1)
    .prepare();

export function getOwnerUserId(db: DbQueryConnection): string {
  const owner = prepareCachedQuery(db, prepareGetOwnerUserId).get();
  if (owner === undefined) {
    throw new Error("This bb has no owner user; its database was not migrated");
  }
  return owner.id;
}
