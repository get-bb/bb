/**
 * A person's own tokens (docs/protocol/2-calls.md, "A token that acts as a person"): made by a
 * signed-in member for themselves in the shell's Settings (`/shell/tokens`, http/shell.ts),
 * never with a token. With one, a tool outside the box (git on a laptop, an MCP client, a
 * script) calls as that member, from anywhere, through the same checks as a thread's token
 * (callers.ts), reaching every public API in the workspace.
 *
 * Unlike a backend's token (tokens.ts, a JWT that lives an hour), it lives for days, so it is a
 * random secret with a prefix that says what it is (`bbx_`), and only its SHA-256 is kept: a copy
 * of the database gives no token, and a leaked one is found by its prefix (a secret scanner) and
 * then by its hash (which row it is). It is shown once, in the answer that made it.
 *
 * It ends at its time, when its member or the owner ends it, and when its member is removed
 * (each use checks, and removal closes what it holds open: access.ts). What it holds open is
 * tracked under `token:<id>`, as a backend's token is under `token:<jti>`.
 */
import { Context, Effect, Layer } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { Access, tokenSession } from "./access.ts";
import { Db, type DbShape } from "./db.ts";
import { invalidInput, notFound, type Refused } from "./errors.ts";
import type { Member } from "./members.ts";
import { Settings } from "./settings.ts";

/** What a use of a token that has ended is told. */
export const personalEnded =
  "This token has ended: it was ended in Settings, its time is up, or the person it was for is no longer in the workspace.";

/** What every personal token begins with. */
export const personalPrefix = "bbx_";

/** The lives a person picks from, in days; the default is 90. None is without an end. */
export const personalLives = [7, 30, 90, 365] as const;
export const defaultPersonalDays = 90;

/** "Last used" is written at most this often for one token: not on every call. */
export const lastUsedStepMs = 60 * 60 * 1000;

/** How long a row is kept after its token ended, so that a use of it can say it has ended. */
const endedKeptMs = 30 * 24 * 60 * 60 * 1000;

/** The letters a token's secret is made of: letters and digits, so a double click selects it. */
const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** 40 letters of 62, about 238 bits, each drawn evenly (bytes past 247 are drawn again). */
const secret = () => {
  let out = "";
  while (out.length < 40) {
    for (const byte of randomBytes(48)) {
      if (byte >= 248) continue;
      out += alphabet[byte % 62];
      if (out.length === 40) break;
    }
  }
  return out;
};

export const hashOf = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** A token's row, as the checks read it. */
export interface PersonalRow {
  readonly id: string;
  readonly member: string;
  readonly name: string;
  readonly expires_at: number;
  readonly ended_at: number | null;
  readonly last_used_at: number | null;
}

/** The row of this token, by its hash, if the platform made it and has not forgotten it. */
export const personalRow = (db: DbShape, token: string) =>
  db.get<PersonalRow>(
    `select id, member, name, expires_at, ended_at, last_used_at from personal_tokens
     where hash = ?`,
    hashOf(token),
  );

/** Writes "last used" for a token that was just used, unless it was written lately. */
export const markUsed = (db: DbShape, row: PersonalRow) => {
  const now = Date.now();
  if (row.last_used_at !== null && now - row.last_used_at < lastUsedStepMs)
    return;
  db.run(
    "update personal_tokens set last_used_at = ? where id = ?",
    now,
    row.id,
  );
};

/** A token as a list shows it: never the token itself. */
export interface PersonalTokenView {
  readonly id: string;
  readonly name: string;
  readonly member: { readonly id: string; readonly name: string };
  /** Milliseconds since 1970. */
  readonly madeAt: number;
  /** When it was last used, to within an hour; null if never. */
  readonly lastUsedAt: number | null;
  readonly expiresAt: number;
}

/** A name: what the token is for, up to 100 characters, not blank. */
export const nameProblem = (name: unknown) =>
  typeof name !== "string" ||
  name.trim().length === 0 ||
  name.length > 100 ||
  [...name].some((c) => c.charCodeAt(0) < 0x20 || c === "\u007f")
    ? "name must be 1 to 100 characters, with no control character: what the token is for."
    : undefined;

export interface PersonalTokensShape {
  /** A new token for `member`, named, living `days` (one of `personalLives`). */
  readonly make: (
    member: Member,
    name: unknown,
    days: unknown,
  ) => Effect.Effect<PersonalTokenView & { readonly token: string }, Refused>;
  /** The tokens that hold now: the owner sees everyone's, a member their own. Newest first. */
  readonly list: (viewer: Member) => ReadonlyArray<PersonalTokenView>;
  /** Ends one, and closes what it holds open: the owner ends anyone's, a member their own. */
  readonly end: (viewer: Member, id: string) => Effect.Effect<void, Refused>;
}

export class PersonalTokens extends Context.Service<
  PersonalTokens,
  PersonalTokensShape
>()("bb-box/PersonalTokens") {
  static readonly layer = Layer.effect(
    PersonalTokens,
    Effect.gen(function* () {
      const db = yield* Db;
      const settings = yield* Settings;
      const access = yield* Access;

      const views = (where: string, ...params: Array<string | number>) =>
        db
          .all<{
            id: string;
            name: string;
            member: string;
            member_name: string;
            made_at: number;
            last_used_at: number | null;
            expires_at: number;
          }>(
            `select t.id, t.name, t.member, u.name as member_name, t.made_at, t.last_used_at,
               t.expires_at
             from personal_tokens t join "user" u on u.id = t.member
             where t.ended_at is null and t.expires_at > ? and u.role in ('owner', 'member')
               ${where}
             order by t.made_at desc, t.id`,
            Date.now(),
            ...params,
          )
          .map((row): PersonalTokenView => ({
            id: row.id,
            name: row.name,
            member: { id: row.member, name: row.member_name },
            madeAt: row.made_at,
            lastUsedAt: row.last_used_at,
            expiresAt: row.expires_at,
          }));

      const make = (member: Member, name: unknown, days: unknown) =>
        Effect.gen(function* () {
          const problem = nameProblem(name);
          if (problem !== undefined) return yield* invalidInput(problem);
          const life = days === undefined ? defaultPersonalDays : days;
          if (!personalLives.includes(life as never)) {
            return yield* invalidInput(
              `days must be one of ${personalLives.slice(0, -1).join(", ")} or ${personalLives.at(-1)}: how long the token lasts.`,
            );
          }
          const now = Date.now();
          // Rows of tokens long ended, or of members no longer here, are of no more use.
          db.run(
            `delete from personal_tokens
             where coalesce(ended_at, expires_at) < ?
               or member not in (select id from "user")`,
            now - endedKeptMs,
          );
          const token = personalPrefix + secret();
          const id = `pt_${randomBytes(8).toString("hex")}`;
          const lifeMs =
            settings.personalTokenSeconds === undefined
              ? (life as number) * 24 * 60 * 60 * 1000
              : settings.personalTokenSeconds * 1000;
          db.run(
            `insert into personal_tokens (id, hash, member, name, made_at, expires_at)
             values (?, ?, ?, ?, ?, ?)`,
            id,
            hashOf(token),
            member.id,
            name as string,
            now,
            now + lifeMs,
          );
          return {
            token,
            id,
            name: name as string,
            member: { id: member.id, name: member.name },
            madeAt: now,
            lastUsedAt: null,
            expiresAt: now + lifeMs,
          };
        });

      const list = (viewer: Member) =>
        viewer.role === "owner"
          ? views("")
          : views("and t.member = ?", viewer.id);

      const end = (viewer: Member, id: string) =>
        Effect.gen(function* () {
          const mine = list(viewer).some((token) => token.id === id);
          // Another member's token is not one this member can see: the same answer as none.
          if (!mine) return yield* notFound("There is no such token.");
          db.run(
            "update personal_tokens set ended_at = ? where id = ? and ended_at is null",
            Date.now(),
            id,
          );
          yield* access.endSession(tokenSession(id));
        });

      return PersonalTokens.of({ make, list, end });
    }),
  );
}
