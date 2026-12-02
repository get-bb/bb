import type { AppDatabase } from "@do-code/runtime";

/**
 * A person's picture: Better Auth's `user.image`, which every list of people already reads.
 *
 * What it holds follows the person's choice (`docode_user_settings.picture`):
 * - null, the default: their GitHub account's picture while a GitHub account is linked to their
 *   sign-in (or whatever their sign-up gave, such as Google's, until one is).
 * - `own`: one they uploaded, kept in `docode_user_pictures` and served at `pictureUrl`. A later
 *   GitHub sign-in does not replace it.
 * - `none`: no picture, so their initials are drawn.
 */
export type PictureChoice = "own" | "none" | null;

/** The image types a picture may be. The app sends WebP or JPEG; PNG for anything else. */
export const PICTURE_TYPES = ["image/webp", "image/jpeg", "image/png"] as const;
export type PictureType = (typeof PICTURE_TYPES)[number];

/** The most a picture may weigh. The app sends one of 256 pixels square, some 20 kB. */
export const MAX_PICTURE_BYTES = 256 * 1024;

/** Where a person's own picture is served: `GET`, to anyone signed in. */
export const PICTURE_PATH = /^\/api\/v1\/users\/([^/]+)\/picture$/;

/** The address of a person's own picture: a new one has a new address, so it can be cached. */
export const pictureUrl = (userId: string, at: number) =>
  `/api/v1/users/${encodeURIComponent(userId)}/picture?v=${at}`;

/** A GitHub account's picture, by the account's numeric id, as Better Auth's sign-up keeps it. */
export const githubPicture = (githubId: string) =>
  `https://avatars.githubusercontent.com/u/${encodeURIComponent(githubId)}?v=4`;

const GITHUB_PICTURE = /^https:\/\/avatars\.githubusercontent\.com\/u\//;

/** Whether the bytes are of the type they say: the first bytes of each. */
export function looksLike(type: PictureType, bytes: Uint8Array): boolean {
  const starts = (...prefix: number[]) => prefix.every((byte, at) => bytes[at] === byte);
  switch (type) {
    case "image/png":
      return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "image/webp":
      // RIFF....WEBP
      return (
        starts(0x52, 0x49, 0x46, 0x46) &&
        [0x57, 0x45, 0x42, 0x50].every((b, i) => bytes[8 + i] === b)
      );
  }
}

export async function choiceOf(db: AppDatabase, userId: string): Promise<PictureChoice> {
  const row = await db.get<{ picture: string | null }>(
    "SELECT picture FROM docode_user_settings WHERE user_id = ?",
    userId,
  );
  return row?.picture === "own" || row?.picture === "none" ? row.picture : null;
}

async function setChoice(db: AppDatabase, userId: string, choice: PictureChoice) {
  await db.run(
    `INSERT INTO docode_user_settings (user_id, picture) VALUES (?, ?)
     ON CONFLICT (user_id) DO UPDATE SET picture = excluded.picture`,
    userId,
    choice,
  );
}

/** The GitHub account linked to a person's sign-in: its picture, or null with none linked. */
export async function linkedGithubPicture(db: AppDatabase, userId: string): Promise<string | null> {
  const row = await db.get<{ accountId: string }>(
    "SELECT accountId FROM account WHERE userId = ? AND providerId = 'github' LIMIT 1",
    userId,
  );
  return row === undefined ? null : githubPicture(row.accountId);
}

/**
 * Bring a person's picture in line with their GitHub account, after one was linked, signed in
 * with or unlinked. Only while they have not chosen otherwise: then a linked account's picture
 * is theirs, and with none linked a GitHub picture left from before goes.
 */
export async function followGithub(db: AppDatabase, userId: string): Promise<void> {
  if ((await choiceOf(db, userId)) !== null) return;
  const github = await linkedGithubPicture(db, userId);
  if (github !== null) {
    await db.run(
      "UPDATE user SET image = ? WHERE id = ? AND image IS NOT ?",
      github,
      userId,
      github,
    );
    return;
  }
  const row = await db.get<{ image: string | null }>("SELECT image FROM user WHERE id = ?", userId);
  if (row?.image != null && GITHUB_PICTURE.test(row.image)) {
    await db.run("UPDATE user SET image = NULL WHERE id = ?", userId);
  }
}

/**
 * Everyone who has a GitHub account linked, has no picture and chose none: given their GitHub
 * one. Run once, for the people who linked GitHub before a link brought its picture.
 */
export async function backfillGithubPictures(db: AppDatabase): Promise<void> {
  await db.run(
    `UPDATE user SET image = 'https://avatars.githubusercontent.com/u/' || (
       SELECT a.accountId FROM account a WHERE a.userId = user.id AND a.providerId = 'github' LIMIT 1
     ) || '?v=4'
     WHERE image IS NULL
       AND EXISTS (SELECT 1 FROM account a WHERE a.userId = user.id AND a.providerId = 'github')
       AND NOT EXISTS (
         SELECT 1 FROM docode_user_settings s WHERE s.user_id = user.id AND s.picture IS NOT NULL
       )`,
  );
}

/** Keep a picture of the person's own and make it theirs. */
export async function setOwnPicture(
  db: AppDatabase,
  userId: string,
  picture: { type: PictureType; bytes: Uint8Array },
  now = Date.now(),
): Promise<void> {
  await db.batch([
    {
      sql: `INSERT INTO docode_user_pictures (user_id, mime_type, data, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (user_id) DO UPDATE SET mime_type = excluded.mime_type,
              data = excluded.data, updated_at = excluded.updated_at`,
      params: [userId, picture.type, picture.bytes, now],
    },
    {
      sql: `INSERT INTO docode_user_settings (user_id, picture) VALUES (?, 'own')
            ON CONFLICT (user_id) DO UPDATE SET picture = 'own'`,
      params: [userId],
    },
    { sql: "UPDATE user SET image = ? WHERE id = ?", params: [pictureUrl(userId, now), userId] },
  ]);
}

/** Their GitHub account's picture again (none while none is linked), or no picture at all. */
export async function choosePicture(
  db: AppDatabase,
  userId: string,
  choice: "github" | "none",
): Promise<void> {
  await db.run("DELETE FROM docode_user_pictures WHERE user_id = ?", userId);
  if (choice === "none") {
    await setChoice(db, userId, "none");
    await db.run("UPDATE user SET image = NULL WHERE id = ?", userId);
    return;
  }
  await setChoice(db, userId, null);
  await db.run(
    "UPDATE user SET image = ? WHERE id = ?",
    await linkedGithubPicture(db, userId),
    userId,
  );
}

/** A person's own picture, to serve. */
export async function readPicture(
  db: AppDatabase,
  userId: string,
): Promise<{ type: string; bytes: Uint8Array } | undefined> {
  const row = await db.get<{ mime_type: string; data: Uint8Array | ArrayBuffer | number[] }>(
    "SELECT mime_type, data FROM docode_user_pictures WHERE user_id = ?",
    userId,
  );
  if (row === undefined) return undefined;
  const bytes =
    row.data instanceof Uint8Array
      ? row.data
      : row.data instanceof ArrayBuffer
        ? new Uint8Array(row.data)
        : Uint8Array.from(row.data);
  return { type: row.mime_type, bytes };
}
