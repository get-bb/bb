// What the links to a thread's pictures, files and uploads name, worked out without the
// server: the gateway serves the links (packages/server/src/pages.ts) and the page asks for them
// (`@bb-box/agents-client/pages`), and both read the same ids.
import { parsePlace } from "./workplace.ts";

/** What stands where a thread's id would, in a link to an upload that no thread has yet. */
export const UPLOAD_LINK_THREAD = "pending";

/** The attachment id of the `index`th picture (from zero) of a message, or undefined. */
export function imageAttachmentId(
  threadId: string,
  messageId: string,
  index: number,
): string | undefined {
  // `img<n>-<length of the thread's id>-<thread id><message id>`: the ids are read back by
  // length, so a `-` inside either of them is no trouble. An attachment id may hold up to 128
  // letters, digits, `_` and `-`, which every id Agents' client makes fits.
  const id = `img${index}-${threadId.length}-${threadId}${messageId}`;
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : undefined;
}

/** What an attachment id of `imageAttachmentId` names; undefined for any other attachment's id. */
export function imageOfAttachmentId(
  attachmentId: string,
): { threadId: string; messageId: string; index: number } | undefined {
  const match = /^img(\d{1,3})-(\d{1,3})-([A-Za-z0-9_-]+)$/.exec(attachmentId);
  if (match === null) return undefined;
  const length = Number(match[2]);
  const rest = match[3]!;
  if (length === 0 || rest.length <= length) return undefined;
  return {
    threadId: rest.slice(0, length),
    messageId: rest.slice(length),
    index: Number(match[1]),
  };
}

/**
 * The attachment id of a file a thread keeps: the upload's id, a `-`, the thread's id. The
 * page asks for a link to an attachment by its id and nothing else, so the id says
 * which thread's file it is. Undefined when the two cannot be an attachment's id together.
 */
export function fileAttachmentId(
  threadId: string,
  uploadId: string,
): string | undefined {
  const id = `${uploadId}-${threadId}`;
  return fileOfAttachmentId(id)?.threadId === threadId ? id : undefined;
}

/** What an attachment id of `fileAttachmentId` names; undefined for any other attachment's id. */
export function fileOfAttachmentId(
  attachmentId: string,
): { threadId: string; id: string } | undefined {
  if (attachmentId.length > 128) return undefined;
  const match = /^(u[0-9a-f]{32})-([A-Za-z0-9_-]+)$/.exec(attachmentId);
  return match === null ? undefined : { id: match[1]!, threadId: match[2]! };
}

/** A `visual` call's page: `vis_` and ten or more lowercase letters and digits. */
const VISUAL_ID = /^vis_[a-z0-9]{10,}$/;
/**
 * A visual's attachment id: `<visual id>-<thread id>`. A reference may hold 256 characters of
 * anything, but the page's "Open in panel" button hands the id on as a chat attachment's, which
 * is at most 128 letters, digits, `_` and `-`.
 */
const VISUAL_ATTACHMENT_ID = /^(vis_[a-z0-9]{10,})-([A-Za-z0-9_-]+)$/;

/** What an attachment id of `visualAttachmentId` names; undefined for any other attachment's id. */
export function visualOfAttachmentId(
  attachmentId: string,
): { threadId: string; id: string } | undefined {
  const match =
    attachmentId.length > 128 ? null : VISUAL_ATTACHMENT_ID.exec(attachmentId);
  return match === null ? undefined : { threadId: match[2]!, id: match[1]! };
}

/**
 * The attachment id of a thread's visual: the visual's id, a `-`, the thread's id. A visual's
 * id holds no `-`, so the first one ends it whatever the thread's id holds. Undefined when the
 * id is not a visual's, the thread's id has a character an attachment id may not, or the two
 * are too long together.
 */
export function visualAttachmentId(
  threadId: string,
  visualId: string,
): string | undefined {
  if (!VISUAL_ID.test(visualId)) return undefined;
  const attachmentId = `${visualId}-${threadId}`;
  const named = visualOfAttachmentId(attachmentId);
  return named?.threadId === threadId && named.id === visualId
    ? attachmentId
    : undefined;
}

/** An upload's id: what the front mints for a place to post to, and nothing a client chose. */
const UPLOAD_ID = /^u[0-9a-f]{32}$/;
export const isUploadId = (id: string): boolean => UPLOAD_ID.test(id);
/** Where a person's upload is kept among the deployment's uploads (`Platform.uploads`). */
export const uploadKey = (userId: string, id: string) => `${userId}/${id}`;

/**
 * Where a picture a reply names is, from the path the client asks for. A reply's `![](shot.png)`
 * is joined by the client to the thread's place (`dc://<thread>/<machine><path>`), which says
 * the machine; an absolute path says none, and is read where the thread works now. Undefined
 * for a place of another thread. Whether the name is a picture's is the machine's to say when
 * it is read (`machines.readMedia`).
 */
export function mediaPlaceOf(
  threadId: string,
  asked: string,
): { machine?: string; path: string } | undefined {
  if (!asked.startsWith("dc://")) return { path: asked };
  const place = parsePlace(asked);
  if (place === undefined || place.threadId !== threadId || place.path === null)
    return undefined;
  // A place that is a machine's home is written `/~`, and what is under it `/~/…`.
  const path = place.path.startsWith("/~/") ? place.path.slice(1) : place.path;
  return { machine: place.machine, path };
}

/** The pictures a machine's file is shown as, by its name's ending (`machines.readMedia`). */
export const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
/** What kind of picture a path names, or undefined when it is not one `readMedia` reads. */
export const mediaTypeOf = (path: string): string | undefined =>
  MEDIA_TYPES[/\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""];
