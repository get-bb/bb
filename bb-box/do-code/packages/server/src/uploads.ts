// Where a file a person attaches is posted before its message is sent: `POST
// /api/v1/uploads/<id>?u=&n=&e=&s=`, a place signed for that one upload (who may post it, how
// many bytes at most, until when) with the deployment's secret. `uploads.place` hands such
// places out, and the other `uploads` operations read a person's own uploads back when the
// message goes (the page: packages/client/src/page/uploads.ts).
// What is posted is kept in the deployment's uploads under the person and the upload's id.
import { fail, OpError, uploads as uploadOps } from "@do-code/plugin";
import {
  BodyTooLarge,
  MAX_MESSAGE_FILE_BYTES,
  MAX_MESSAGE_IMAGE_CHARS,
  readLimited,
} from "@do-code/protocol";
import type { Platform } from "./platform.ts";
import type { RealmHost } from "./realm.ts";
import { hmacKey, isUploadId, linkSecret, toBase64Url, uploadKey } from "./pages.ts";

export const UPLOADS_PREFIX = "/api/v1/uploads/";

const encoder = new TextEncoder();
/** What a place to post to is signed as: who may post which upload, how much of it, until when. */
const statement = (userId: string, id: string, size: number, expiresAt: number) =>
  encoder.encode(["do-code.upload.v1", userId, id, String(size), String(expiresAt)].join("\n"));

/** A place for this person to post this upload of at most `size` bytes to, until `expiresAt`. */
export async function signUploadPlace(
  secret: string,
  place: { userId: string; id: string; size: number; expiresAt: number },
): Promise<string> {
  const { userId, id, size, expiresAt } = place;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign"),
    statement(userId, id, size, expiresAt),
  );
  const query = new URLSearchParams({
    u: userId,
    n: String(size),
    e: String(expiresAt),
    s: toBase64Url(new Uint8Array(signature)),
  });
  return `${UPLOADS_PREFIX}${id}?${query}`;
}

const text = (status: number, message: string) =>
  new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

const idOf = (pathname: string): string | undefined =>
  pathname.startsWith(UPLOADS_PREFIX) ? pathname.slice(UPLOADS_PREFIX.length) : undefined;

/**
 * Take the bytes posted to a signed place. The signature is the whole permission: no cookie is
 * read. Undefined for a path that is not an upload's.
 */
export async function receiveUpload(
  request: Request,
  platform: Pick<Platform, "env" | "config" | "uploads">,
  now: () => number = Date.now,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const id = idOf(url.pathname);
  if (id === undefined) return undefined;
  if (request.method !== "POST") return text(405, "Method not allowed");
  const secret = linkSecret(platform);
  const userId = url.searchParams.get("u") ?? "";
  const size = Number(url.searchParams.get("n") ?? "");
  const expiresAt = Number(url.searchParams.get("e") ?? "");
  const signature = (url.searchParams.get("s") ?? "").replaceAll("-", "+").replaceAll("_", "/");
  let signed: Uint8Array<ArrayBuffer>;
  try {
    const raw = atob(signature);
    signed = new Uint8Array(new ArrayBuffer(raw.length));
    for (let at = 0; at < raw.length; at++) signed[at] = raw.charCodeAt(at);
  } catch {
    return text(403, "This is not a place to upload to.");
  }
  const ours =
    secret !== "" &&
    isUploadId(id) &&
    userId !== "" &&
    !/[\r\n]/.test(userId) &&
    Number.isSafeInteger(size) &&
    Number.isSafeInteger(expiresAt) &&
    (await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret, "verify"),
      signed,
      statement(userId, id, size, expiresAt),
    ));
  if (!ours || now() >= expiresAt) {
    return text(403, "This is not a place to upload to, or it has run out.");
  }
  // Said before the bytes are read, where the browser says how many are coming.
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > size) return text(413, "That is more than was said would be uploaded.");
  // Counted as they arrive: a body sent without a length, or with a false one, is refused once
  // it passes the size that was signed, not after all of it is held.
  let bytes: Uint8Array;
  try {
    bytes = await readLimited(request.body, size);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      return text(413, "That is more than was said would be uploaded.");
    }
    throw error;
  }
  if (bytes.length === 0) return text(400, "Nothing was uploaded.");
  const contentType = (request.headers.get("content-type") ?? "")
    .split(";")[0]!
    .trim()
    .toLowerCase();
  await platform.uploads.put(uploadKey(userId, id), bytes, {
    contentType: contentType === "" ? "application/octet-stream" : contentType.slice(0, 100),
  });
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/** How long a place to post an upload to lasts. */
export const UPLOAD_URL_TTL_MS = 10 * 60_000;
/** How long an upload waits for its message. A draft may be left for days and sent then. */
export const UPLOAD_KEPT_MS = 7 * 24 * 60 * 60_000;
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
  platform: Pick<Platform, "env" | "config" | "uploads">,
  now: () => number = Date.now,
) {
  const store = platform.uploads;
  const person = (caller: { user: string | null }): string => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first");
    return caller.user;
  };
  const about = (found: { size: number; contentType?: string; uploadedAt: number }) => ({
    size: found.size,
    contentType: found.contentType ?? null,
    uploadedAt: found.uploadedAt,
  });
  /** What a person left behind: uploads whose message never went. Looked at when they add one. */
  const sweep = async (userId: string) => {
    const prefix = uploadKey(userId, "");
    const old = (await store.list(prefix)).filter((one) => now() - one.uploadedAt > UPLOAD_KEPT_MS);
    await Promise.all(old.map((one) => store.delete(one.key)));
  };

  host.core.implement(uploadOps.place, async ({ size }, { caller }) => {
    const userId = person(caller);
    const secret = linkSecret(platform);
    if (secret === "") fail("invalid", "This server has no secret to sign an upload's place with.");
    const id = `u${crypto.randomUUID().replaceAll("-", "")}`;
    const expiresAt = now() + UPLOAD_URL_TTL_MS;
    const url = await signUploadPlace(secret, {
      userId,
      id,
      size: Math.min(size, MAX_MESSAGE_FILE_BYTES),
      expiresAt,
    });
    void sweep(userId).catch(() => {});
    return { id, url, expiresAt };
  });
  host.core.implement(uploadOps.about, async ({ id }, { caller }) => {
    const userId = person(caller);
    if (!isUploadId(id)) return { upload: null };
    const found = await store.head(uploadKey(userId, id));
    return { upload: found === undefined ? null : about(found) };
  });
  host.core.implement(uploadOps.read, async ({ id }, { caller }) => {
    const userId = person(caller);
    if (!isUploadId(id)) return { upload: null };
    const found = await store.get(uploadKey(userId, id));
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
