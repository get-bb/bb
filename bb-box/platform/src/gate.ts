/**
 * Who may make an account. It runs inside Better Auth's own transaction (auth.ts), on Better
 * Auth's connection, at the moment the `user` row is about to be written, so no route into
 * creating a user is ungated, and the account, its role and the invitation it spent are written
 * together or not at all.
 *
 * - While there is no owner, only someone holding the setup token (printed at start) may sign up,
 *   and becomes the owner.
 * - After that, only someone holding an unused invitation link, who becomes a member.
 *
 * The same for an account made with a password and one made through GitHub.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type RefusalCode, refusals } from "./refusals.ts";

export type Role = "owner" | "member";

export const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const newId = (prefix: string) =>
  `${prefix}_${randomBytes(8).toString("hex")}`;

/** A sign-up that is not let in: the sentence for the person, and its code (refusals.ts). */
export class Refusal extends Error {
  readonly code: RefusalCode;
  constructor(message: string, code: RefusalCode) {
    super(message);
    this.code = code;
  }
}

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
) => !!token && isSetupHash(dataDir, hash(token));

const isSetupHash = (dataDir: string, tokenHash: string | undefined) => {
  if (!tokenHash) return false;
  try {
    return readFileSync(setupFile(dataDir), "utf8").trim() === tokenHash;
  } catch {
    return false;
  }
};

/** The sentence for a sign-up that is not let in, the same wherever it is decided. */
export const refusalFor = (
  ownerExists: boolean,
  invitation: string | null | undefined,
) => refusals[refusalCodeFor(ownerExists, invitation)];

const refusalCodeFor = (
  ownerExists: boolean,
  invitation: string | null | undefined,
): RefusalCode =>
  !ownerExists
    ? "needs_setup"
    : invitation
      ? "invitation_used"
      : "needs_invitation";

/**
 * What an account about to be made comes with: the setup token or the invitation, each as its
 * hash (`hash`). A sign-up with a password hands them over as headers; one through GitHub has
 * them carried through GitHub and back in the state of the sign-in, on the server (auth.ts).
 */
export interface Claim {
  readonly setup?: string | undefined;
  readonly invitation?: string | undefined;
}

/** The claim a sign-up's headers make. */
export const claimOf = (
  setup: string | null | undefined,
  invitation: string | null | undefined,
): Claim => ({
  ...(setup ? { setup: hash(setup) } : {}),
  ...(invitation ? { invitation: hash(invitation) } : {}),
});

/**
 * Decides the role of the account about to be made with id `userId`, and spends the invitation
 * it came with. Throws a `Refusal` with a sentence for the person otherwise. `ready` is asked
 * once the link would let the person in and before anything is spent: it throws a `Refusal` of
 * its own for an account that cannot be made whatever its link (one through GitHub with no
 * verified email), so that such a refusal leaves the link as it was.
 */
export const admit = (
  db: DatabaseSync,
  dataDir: string,
  userId: string,
  claim: Claim,
  ready: () => void = () => undefined,
): Role => {
  const refuse = (ownerExists: boolean) => {
    const code = refusalCodeFor(ownerExists, claim.invitation);
    return new Refusal(refusals[code], code);
  };
  if (!hasOwner(db)) {
    if (!isSetupHash(dataDir, claim.setup)) throw refuse(false);
    ready();
    return "owner";
  }
  if (!claim.invitation) throw refuse(true);
  const open = db
    .prepare(
      "select 1 from invitation where token_hash = ? and used_at is null",
    )
    .get(claim.invitation);
  if (open === undefined) throw refuse(true);
  ready();
  const spent = db
    .prepare(
      "update invitation set used_at = ?, used_by = ? where token_hash = ? and used_at is null",
    )
    .run(Date.now(), userId, claim.invitation).changes;
  if (Number(spent) !== 1) throw refuse(true);
  return "member";
};
