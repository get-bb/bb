import {
  getExperiments,
  getRequireSignIn,
  hasOtherPeople,
  type DbConnection,
} from "@bb/db";
import {
  SHARING_NEEDS_SIGN_IN_ERROR_CODE,
  SHARING_OFF_ERROR_CODE,
  type CurrentPersonResponse,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";

/**
 * Two experiments bring sign-in. Once other people use a bb it stays, whatever
 * is switched off, because without it each of them would be the owner.
 */
export function isSignInAvailable(db: DbConnection): boolean {
  const { serverRoutes, sharing } = getExperiments(db);
  return serverRoutes || sharing || hasOtherPeople(db);
}

export function isSignInRequired(db: DbConnection): boolean {
  return getRequireSignIn(db) && isSignInAvailable(db);
}

/** Without sign-in nobody can tell one person from another. */
export function sharingState(
  db: DbConnection,
): CurrentPersonResponse["sharing"] {
  if (!getExperiments(db).sharing) return "off";
  return isSignInRequired(db) ? "on" : "needs-sign-in";
}

export function requireSharing(db: DbConnection): void {
  const state = sharingState(db);
  if (state === "off")
    throw new ApiError(
      409,
      SHARING_OFF_ERROR_CODE,
      'Turn on "Sharing with other people" first, in Settings → Experiments or with bb settings experiment sharing true',
    );
  if (state === "needs-sign-in")
    throw new ApiError(
      409,
      SHARING_NEEDS_SIGN_IN_ERROR_CODE,
      "Turn on Require sign-in first, in Settings → Devices or with bb access require-sign-in on. Without it, everyone who can reach this bb is its owner.",
    );
}

/** Anyone who can reach a bb without sign-in is its owner. */
export function assertSignInMayEnd(db: DbConnection): void {
  if (hasOtherPeople(db))
    throw new ApiError(
      409,
      "sign_in_needed_for_people",
      "Other people use this bb, and without sign-in each of them would be its owner. Remove them first.",
    );
}
