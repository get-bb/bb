/**
 * Who may make an account. It runs inside Better Auth's own transaction (auth.ts), on Better
 * Auth's connection, at the moment the `user` row is about to be written, so no route into
 * creating a user is ungated, and the account, its role and the invitation it spent are written
 * together or not at all.
 *
 * - While there is no owner, only someone holding the setup token (printed at start) may sign up,
 *   and becomes the owner.
 * - After that, only someone holding an unused invitation link, who becomes a member.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export type Role = "owner" | "member";

export const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const newId = (prefix: string) =>
  `${prefix}_${randomBytes(8).toString("hex")}`;

export class Refusal extends Error {}

const setupFile = (dataDir: string) => join(dataDir, "setup-token.sha256");

export const hasOwner = (db: DatabaseSync) =>
  db.prepare(`select 1 from "user" where role = 'owner'`).get() !== undefined;

/** Makes a new setup token, keeping only its hash. Every start without an owner makes one. */
export const makeSetupToken = (dataDir: string) => {
  const token = randomBytes(24).toString("base64url");
  writeFileSync(setupFile(dataDir), hash(token), { mode: 0o600 });
  return token;
};

export const forgetSetupToken = (dataDir: string) =>
  rmSync(setupFile(dataDir), { force: true });

export const isSetupToken = (
  dataDir: string,
  token: string | null | undefined,
) => {
  if (!token) return false;
  try {
    return readFileSync(setupFile(dataDir), "utf8").trim() === hash(token);
  } catch {
    return false;
  }
};

/** The sentence for a sign-up that is not let in, the same wherever it is decided. */
export const refusalFor = (
  ownerExists: boolean,
  invitation: string | null | undefined,
) =>
  !ownerExists
    ? "The first account needs the setup address printed where the platform was started."
    : invitation
      ? "This invitation link has been used or is not valid."
      : "Sign-up needs an invitation link from the owner.";

/**
 * Decides the role of the account about to be made with id `userId`, and spends the invitation
 * it came with. Throws a `Refusal` with a sentence for the person otherwise.
 */
export const admit = (
  db: DatabaseSync,
  dataDir: string,
  userId: string,
  setup: string | null | undefined,
  invitation: string | null | undefined,
): Role => {
  if (!hasOwner(db)) {
    if (isSetupToken(dataDir, setup)) return "owner";
    throw new Refusal(refusalFor(false, invitation));
  }
  if (!invitation) throw new Refusal(refusalFor(true, invitation));
  const spent = db
    .prepare(
      "update invitation set used_at = ?, used_by = ? where token_hash = ? and used_at is null",
    )
    .run(Date.now(), userId, hash(invitation)).changes;
  if (Number(spent) !== 1) throw new Refusal(refusalFor(true, invitation));
  return "member";
};
