import { getExperiments, getRequireSignIn, type DbConnection } from "@bb/db";

export function isSignInRequired(db: DbConnection): boolean {
  return getExperiments(db).deviceSignIn && getRequireSignIn(db);
}
