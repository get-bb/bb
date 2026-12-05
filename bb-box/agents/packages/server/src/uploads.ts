// Where a file a person attaches is posted before its message is sent: `POST
// /api/v1/uploads/<id>?u=&n=&e=&s=`, a place signed for that one upload (who may post it, how
// many bytes at most, until when) with the deployment's secret. `uploads.place` hands such
// places out, and the other `uploads` operations read a person's own uploads back when the
// message goes (the page: packages/client/src/page/uploads.ts).
// What is posted is kept in the deployment's uploads under the person and the upload's id, until
// its message takes it or for a week, and one made only to be saved by its link for an hour: the
// server's store lets go of what is older every hour (`sweepUploads`).
import { fail, OpError, uploads as uploadOps } from "@bb-box/agents-plugin";
import {
  BodyTooLarge,
  MAX_MESSAGE_FILE_BYTES,
  MAX_MESSAGE_IMAGE_CHARS,
} from "@bb-box/agents-protocol";
import type { BlobObject, BlobStore } from "@bb-box/agents-runtime";
import { wasRemoved } from "./app/access.ts";
import type { Platform } from "./platform.ts";
import { cleanFileName } from "./file-names.ts";
import type { RealmHost } from "./realm.ts";
import {
  hmacKey,
  isUploadId,
  linkSecret,
  nothingHere,
  toBase64Url,
  uploadKey,
} from "./pages.ts";

export const UPLOADS_PREFIX = "/api/v1/uploads/";

/** How many uploads one person may be sending at once. */
export const MAX_UPLOADS_AT_ONCE = 4;
/** How many uploads, and how many bytes of them, one person may have that no message took yet. */
export const MAX_UNSENT_UPLOADS = 200;
export const MAX_UNSENT_BYTES = 1024 * 1024 * 1024;

/**
 * Let go of the uploads under `prefix` whose time is up: one made to be saved by its link at its
 * own time (`expiresAt`, `UPLOAD_BRIEF_MS` after it came), any other `UPLOAD_KEPT_MS` after it
 * came. Until then each counts towards its person's limits.
 */
export async function sweepUploads(
  store: BlobStore,
  prefix: string,
  now: number,
): Promise<number> {
  const due = (await store.list(prefix)).filter((one) => now >= uploadDue(one));
  await Promise.all(due.map((one) => store.delete(one.key)));
  return due.length;
}

/** When an upload's time is up (`sweepUploads`). */
export const uploadDue = (
  one: Pick<BlobObject, "expiresAt" | "uploadedAt">,
): number => one.expiresAt ?? one.uploadedAt + UPLOAD_KEPT_MS;

/**
 * An upload as whoever reads it finds it: none once its time is up, though the sweep may not
 * have let go of it yet. Every read of one goes through this.
 */
export const uploadHere = <T extends BlobObject>(
  found: T | undefined,
  now: number,
): T | undefined =>
  found !== undefined && now < uploadDue(found) ? found : undefined;

/** What a person has waiting for a message, as a refusal in words where one more is too many. */
async function unsentRefusal(
  store: BlobStore,
  userId: string,
  adding: number,
): Promise<string | null> {
  const waiting = await store.list(uploadKey(userId, ""));
  if (waiting.length + 1 > MAX_UNSENT_UPLOADS) {
    return `You have ${MAX_UNSENT_UPLOADS} files waiting to be sent already. Send them, or take some off, first.`;
  }
  const bytes = waiting.reduce((sum, one) => sum + one.size, 0);
  if (bytes + adding > MAX_UNSENT_BYTES) {
    return "Your files waiting to be sent would come to more than 1 GB. Send them, or take some off, first.";
  }
  return null;
}

/**
 * Who is sending how many uploads now, and each person's claims one after the other, so that
 * what they have waiting is counted once for each: for each deployment's store of uploads.
 */
const sending = new WeakMap<
  BlobStore,
  { now: Map<string, number>; claims: Map<string, Promise<unknown>> }
>();
const sendingOf = (store: BlobStore) => {
  let known = sending.get(store);
  if (known === undefined) {
    known = { now: new Map(), claims: new Map() };
    sending.set(store, known);
  }
  return known;
};
/** One person's claims, one at a time. */
function oneAtATime<T>(
  store: BlobStore,
  userId: string,
  work: () => Promise<T>,
): Promise<T> {
  const { claims } = sendingOf(store);
  const done = (claims.get(userId) ?? Promise.resolve()).then(work, work);
  const settled = done.then(
    () => {},
    () => {},
  );
  claims.set(userId, settled);
  void settled.then(() => {
    if (claims.get(userId) === settled) claims.delete(userId);
  });
  return done;
}

const encoder = new TextEncoder();
/**
 * What a place to post to is signed as: who may post which upload, how much of it, of what type
 * (`""`: what the post says), under what name (`""`: none), whether it is made only to be saved
 * by its link (`brief`), until when.
 */
type SignedPlace = {
  userId: string;
  id: string;
  size: number;
  contentType: string;
  name: string;
  brief: boolean;
  expiresAt: number;
};
const statement = (place: SignedPlace) =>
  encoder.encode(
    [
      "agents.upload.v4",
      place.userId,
      place.id,
      String(place.size),
      place.contentType,
      place.name,
      place.brief ? "brief" : "",
      String(place.expiresAt),
    ].join("\n"),
  );

/** A media type as a place keeps it: `type/subtype`, lower case, nothing after it. */
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const mediaTypeOf = (value: string): string =>
  value.split(";")[0]!.trim().toLowerCase();

/**
 * Where places to upload to are: on the app's own origin (`UPLOADS_PREFIX`), or under the address
 * the deployment names (`linksUrl`, its open routes on bb box).
 */
export const uploadsBase = (platform: Pick<Platform, "config">): string =>
  platform.config.linksUrl === undefined
    ? UPLOADS_PREFIX
    : `${platform.config.linksUrl}/uploads/`;

/**
 * A place for this person to post one upload of at most `size` bytes to, until `expiresAt`. Its
 * `contentType` is what the upload is kept as, whatever the post says, and its `name` (cleaned,
 * `cleanFileName`) what it is saved under again. The name is in the query, never the path. A
 * `brief` one is let go of `UPLOAD_BRIEF_MS` after it comes.
 */
export async function signUploadPlace(
  secret: string,
  place: Omit<SignedPlace, "name" | "brief"> & {
    name?: string;
    brief?: boolean;
  },
  base: string = UPLOADS_PREFIX,
): Promise<string> {
  const { userId, id, size, contentType, expiresAt } = place;
  const name = place.name ?? "";
  const brief = place.brief === true;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign"),
    statement({ ...place, name, brief }),
  );
  const query = new URLSearchParams({
    u: userId,
    n: String(size),
    t: contentType,
    ...(name === "" ? {} : { f: name }),
    ...(brief ? { b: "1" } : {}),
    e: String(expiresAt),
    s: toBase64Url(new Uint8Array(signature)),
  });
  return `${base}${id}?${query}`;
}

const text = (status: number, message: string) =>
  new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const idOf = (pathname: string): string | undefined =>
  pathname.startsWith(UPLOADS_PREFIX)
    ? pathname.slice(UPLOADS_PREFIX.length)
    : undefined;

/**
 * Take the bytes posted to a signed place. The signature is the whole permission: no cookie is
 * read. Undefined for a path that is not an upload's. Without a good signature, from a member
 * who is still one, every answer is `nothingHere`.
 */
export async function receiveUpload(
  request: Request,
  platform: Pick<Platform, "env" | "config" | "uploads" | "db">,
  now: () => number = Date.now,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const id = idOf(url.pathname);
  if (id === undefined) return undefined;
  if (request.method !== "POST") return nothingHere();
  const secret = linkSecret(platform);
  const userId = url.searchParams.get("u") ?? "";
  const size = Number(url.searchParams.get("n") ?? "");
  const placeType = url.searchParams.get("t") ?? "";
  const name = url.searchParams.get("f") ?? "";
  const brief = url.searchParams.get("b") === "1";
  const expiresAt = Number(url.searchParams.get("e") ?? "");
  const signature = (url.searchParams.get("s") ?? "")
    .replaceAll("-", "+")
    .replaceAll("_", "/");
  let signed: Uint8Array<ArrayBuffer>;
  try {
    const raw = atob(signature);
    signed = new Uint8Array(new ArrayBuffer(raw.length));
    for (let at = 0; at < raw.length; at++) signed[at] = raw.charCodeAt(at);
  } catch {
    return nothingHere();
  }
  const ours =
    secret !== "" &&
    isUploadId(id) &&
    userId !== "" &&
    ![userId, name].some((field) => /[\r\n]/.test(field)) &&
    Number.isSafeInteger(size) &&
    Number.isSafeInteger(expiresAt) &&
    (await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret, "verify"),
      signed,
      statement({
        userId,
        id,
        size,
        contentType: placeType,
        name,
        brief,
        expiresAt,
      }),
    ));
  if (!ours || now() >= expiresAt || (await wasRemoved(platform.db, userId))) {
    return nothingHere();
  }
  // Said before the bytes are read, where the browser says how many are coming.
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > size)
    return text(413, "That is more than was said would be uploaded.");
  const store = platform.uploads;
  const { now: under } = sendingOf(store);
  const already = under.get(userId) ?? 0;
  if (already >= MAX_UPLOADS_AT_ONCE) {
    await request.body?.cancel().catch(() => {});
    return text(
      429,
      `You are sending ${MAX_UPLOADS_AT_ONCE} files already. Send this one once one of them is done.`,
    );
  }
  under.set(userId, already + 1);
  try {
    return await receive(request, platform, now, {
      userId,
      id,
      size,
      placeType,
      name,
      brief,
      expiresAt,
    });
  } finally {
    const left = (under.get(userId) ?? 1) - 1;
    if (left === 0) under.delete(userId);
    else under.set(userId, left);
  }
}

/** The bytes of an upload whose place was signed for it, written as they arrive. */
async function receive(
  request: Request,
  platform: Pick<Platform, "uploads" | "db">,
  now: () => number,
  place: {
    userId: string;
    id: string;
    size: number;
    placeType: string;
    name: string;
    brief: boolean;
    expiresAt: number;
  },
): Promise<Response> {
  const { userId, id, size, placeType, name, brief, expiresAt } = place;
  const store = platform.uploads;
  if (request.body === null) return text(400, "Nothing was uploaded.");
  // Counted as they arrive, and written as they do, never held whole: a body sent without a
  // length, or with a false one, is refused once it passes the size that was signed.
  let counted = 0;
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(piece, controller) {
        counted += piece.byteLength;
        if (counted > size) throw new BodyTooLarge(size);
        controller.enqueue(piece);
      },
    }),
  );
  let received;
  try {
    received = await store.receive(limited);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      return text(413, "That is more than was said would be uploaded.");
    }
    throw error;
  }
  if (received.size === 0) {
    await received.drop();
    return text(400, "Nothing was uploaded.");
  }
  // What the person has waiting is counted and the place taken for one of their uploads at a
  // time, so that two at once cannot both pass the count.
  const refused = await oneAtATime(store, userId, async () => {
    const tooMany = await unsentRefusal(store, userId, received.size);
    if (tooMany !== null) return text(409, tooMany);
    // A place takes one upload. Taken here, in one statement, before the bytes are kept: of
    // two posts to it, one is kept, and a place used once is not used again, even after a
    // delete. Its time and its person are asked again in that statement, now that the bytes
    // are here: a place whose time ran out, or whose member was removed, while they came keeps
    // nothing.
    const at = now();
    await platform.db.run(
      "DELETE FROM agents_used_uploads WHERE expires_at <= ?",
      at,
    );
    const taken = await platform.db.get<{ id: string }>(
      `INSERT INTO agents_used_uploads (id, expires_at)
         SELECT ?, ? WHERE ? > ?
            AND NOT EXISTS (SELECT 1 FROM agents_removed_people WHERE id = ?)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      id,
      expiresAt,
      expiresAt,
      at,
      userId,
    );
    if (taken === undefined) {
      if (at >= expiresAt || (await wasRemoved(platform.db, userId)))
        return nothingHere();
      return text(409, "Something was uploaded to this place already.");
    }
    // The type and the name are the ones signed into the place, never what the post says.
    await received.keep(uploadKey(userId, id), {
      contentType: placeType,
      ...(name === "" ? {} : { name }),
      ...(brief ? { expiresAt: at + UPLOAD_BRIEF_MS } : {}),
    });
    return null;
  });
  if (refused !== null) {
    await received.drop();
    return refused;
  }
  return new Response(null, {
    status: 204,
    headers: { "cache-control": "no-store" },
  });
}

/** How long a place to post an upload to lasts. */
export const UPLOAD_URL_TTL_MS = 10 * 60_000;
/** How long an upload waits for its message. A draft may be left for days and sent then. */
export const UPLOAD_KEPT_MS = 7 * 24 * 60 * 60_000;
/** How long one made only to be saved by its link is kept, where nobody deletes it first. */
export const UPLOAD_BRIEF_MS = 60 * 60_000;
/** How often the server lets go of every person's uploads whose time is up (`sweepUploads`). */
export const UPLOAD_SWEEP_MS = 60 * 60_000;
/** The most of an upload `uploads.read` hands back: a picture, which a message carries whole. */
const MAX_READ_BYTES = Math.floor((MAX_MESSAGE_IMAGE_CHARS * 3) / 4);

/** Base64 of bytes, a piece at a time: a picture is too long for one call's arguments. */
function base64Of(bytes: Uint8Array): string {
  let raw = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    raw += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(raw);
}

/** The `uploads` operations: a person's own uploads, by id, until their message goes. */
export function implementUploads(
  host: RealmHost,
  platform: Pick<Platform, "env" | "config" | "uploads" | "db">,
  now: () => number = Date.now,
) {
  const store = platform.uploads;
  const person = (caller: { user: string | null }): string => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first");
    return caller.user;
  };
  const about = (found: {
    size: number;
    contentType?: string;
    name?: string;
    uploadedAt: number;
  }) => ({
    size: found.size,
    contentType: found.contentType ?? null,
    name: found.name ?? null,
    uploadedAt: found.uploadedAt,
  });
  host.core.implement(
    uploadOps.place,
    async ({ size, contentType, name, brief }, { caller }) => {
      const userId = person(caller);
      const secret = linkSecret(platform);
      if (secret === "")
        fail(
          "invalid",
          "This server has no secret to sign an upload's place with.",
        );
      if (size > MAX_MESSAGE_FILE_BYTES) {
        fail(
          "invalid",
          `That file is larger than ${MAX_MESSAGE_FILE_BYTES / (1024 * 1024)} MB, the most a message's file may be.`,
        );
      }
      // What they left behind is let go of before it is counted, whenever the hourly sweep was.
      await sweepUploads(store, uploadKey(userId, ""), now()).catch(() => {});
      const tooMany = await unsentRefusal(store, userId, size);
      if (tooMany !== null) fail("conflict", tooMany);
      const id = `u${crypto.randomUUID().replaceAll("-", "")}`;
      const expiresAt = now() + UPLOAD_URL_TTL_MS;
      // Always signed: a place asked for with no type keeps what is posted as plain bytes.
      const type =
        contentType === undefined
          ? "application/octet-stream"
          : mediaTypeOf(contentType);
      if (!MEDIA_TYPE.test(type))
        fail("invalid", "That is not a file's type, such as image/png.");
      const saved = name === undefined ? undefined : cleanFileName(name);
      const url = await signUploadPlace(
        secret,
        {
          userId,
          id,
          size,
          contentType: type,
          ...(saved === undefined ? {} : { name: saved }),
          ...(brief === true ? { brief } : {}),
          expiresAt,
        },
        uploadsBase(platform),
      );
      return { id, url, expiresAt };
    },
  );
  host.core.implement(uploadOps.about, async ({ id }, { caller }) => {
    const userId = person(caller);
    if (!isUploadId(id)) return { upload: null };
    const found = uploadHere(await store.head(uploadKey(userId, id)), now());
    return { upload: found === undefined ? null : about(found) };
  });
  host.core.implement(uploadOps.read, async ({ id }, { caller }) => {
    const userId = person(caller);
    if (!isUploadId(id)) return { upload: null };
    const found = uploadHere(await store.get(uploadKey(userId, id)), now());
    if (found === undefined) return { upload: null };
    if (found.size > MAX_READ_BYTES)
      fail("invalid", "That upload is too large to send as a picture.");
    return { upload: { ...about(found), data: base64Of(await found.bytes()) } };
  });
  host.core.implement(uploadOps.delete, async ({ id }, { caller }) => {
    const userId = person(caller);
    if (isUploadId(id)) await store.delete(uploadKey(userId, id));
    return { ok: true as const };
  });
}
