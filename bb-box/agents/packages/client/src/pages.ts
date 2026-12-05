// Links to what the page shows of a thread outside its timeline's text: a visual an agent drew, a
// picture of a message, a file a thread keeps, an upload waiting for its message and a picture
// on a machine that a reply names. The page knows each by an attachment id (or a thread and a
// path); the link is signed by the gateway for the person asking (`pages.link`) and served by it
// at `/api/v1/pages/...` (packages/server/src/pages.ts), which reads what it names as that person
// again each time. The panels beside a thread come with their links from the gateway itself
// (`pages.panels`). See docs/backend-for-front.md, "Pages: visuals, panels, signed links".
import {
  fileOfAttachmentId,
  imageOfAttachmentId,
  isUploadId,
  mediaPlaceOf,
  mediaTypeOf,
  visualOfAttachmentId,
} from "@bb-box/agents-protocol";

/**
 * What the page asks a link for. An `attachment` names a picture of a message, a thread's file,
 * an upload or a visual by its id; a `media-file` a picture on a machine by its thread and path.
 * Every other kind the web names (a workspace's file, a tool's picture, an app's icon, GitHub's
 * media) is something Agents does not keep.
 */
export type PageResource = {
  readonly _tag: string;
  readonly attachmentId?: string;
  readonly threadId?: string;
  readonly path?: string;
  /** "attachment": a link answered as a file to save. Served for a message's picture and an
   * upload not yet sent (`savesByLink`); the other kinds are answered as they always are. */
  readonly disposition?: "inline" | "attachment";
};

/**
 * Whether a link to this attachment can be answered as a file to save (`pages.link`'s
 * `download`): a message's picture, or an upload not yet sent. A file a thread keeps is answered
 * as itself, inline when it can be shown.
 */
export const savesByLink = (attachmentId: string): boolean =>
  imageOfAttachmentId(attachmentId) !== undefined || isUploadId(attachmentId);

/** A link the gateway signed: a path on its origin, good until `expiresAt` (milliseconds). */
export type PageLink = { readonly url: string; readonly expiresAt: number };

/** What a link is made for, as `pages.link` takes it. */
export type PageKind = "image" | "file" | "visual" | "media" | "upload";

/** There is no such attachment for this person: gone, never there, or not theirs to read. */
export class PageMissingError extends Error {
  constructor() {
    super("Attachment was not found.");
    this.name = "PageMissingError";
  }
}

/** Something Agents keeps no link for (or a picture on a machine it could not link). */
export class PageNotKeptError extends Error {
  constructor() {
    super("Agents does not support this.");
    this.name = "PageNotKeptError";
  }
}

export type Pages = {
  /** A link to what `resource` names, signed for the person; refused with one of the errors above. */
  link(resource: PageResource): Promise<PageLink>;
};

export function createPages(options: {
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call: (op: string, input: Record<string, unknown>) => Promise<unknown>;
}): Pages {
  const sign = async (
    kind: PageKind,
    threadId: string | undefined,
    id: string,
    download = false,
  ): Promise<PageLink> => {
    const signed = (await options.call("pages.link", {
      kind,
      ...(threadId === undefined ? {} : { threadId }),
      id,
      ...(download ? { download: true } : {}),
    })) as { url: string; expiresAt: number };
    return { url: signed.url, expiresAt: signed.expiresAt };
  };
  /** Whatever goes wrong making it, the attachment is missing for this person. */
  const missingUnless = async (
    make: () => Promise<PageLink>,
  ): Promise<PageLink> => {
    try {
      return await make();
    } catch {
      throw new PageMissingError();
    }
  };

  return {
    async link(resource) {
      const attachmentId =
        resource._tag === "attachment" ? resource.attachmentId : undefined;
      const download = resource.disposition === "attachment";
      // A picture of a message: the link names it, and serving it checks that this person may
      // read the thread then; nothing is asked now.
      const image =
        attachmentId === undefined
          ? undefined
          : imageOfAttachmentId(attachmentId);
      if (image !== undefined && attachmentId !== undefined) {
        return missingUnless(() =>
          sign("image", image.threadId, attachmentId, download),
        );
      }
      // A file a thread keeps: the link names it, and serving it checks that this person may
      // read the thread then, as for a picture.
      const file =
        attachmentId === undefined
          ? undefined
          : fileOfAttachmentId(attachmentId);
      if (file !== undefined)
        return missingUnless(() => sign("file", file.threadId, file.id));
      // A file this person uploaded and has not sent: the composer asks whether it is still here
      // before it sends a draft that names it, and plays a video from it.
      if (attachmentId !== undefined && isUploadId(attachmentId)) {
        return missingUnless(async () => {
          const about = (await options.call("uploads.about", {
            id: attachmentId,
          })) as {
            upload: unknown;
          };
          if (about.upload === null || about.upload === undefined)
            throw new Error("no such upload");
          return sign("upload", undefined, attachmentId, download);
        });
      }
      // A picture on a machine, which a reply shows (`![](path)`): the link names the thread and
      // the path, and serving it checks that this person may read the thread then.
      const { threadId, path } = resource;
      if (
        resource._tag === "media-file" &&
        threadId !== undefined &&
        path !== undefined &&
        mediaTypeOf(path) !== undefined &&
        mediaPlaceOf(threadId, path) !== undefined
      ) {
        try {
          return await sign("media", threadId, path);
        } catch {
          throw new PageNotKeptError();
        }
      }
      const visual =
        attachmentId === undefined
          ? undefined
          : visualOfAttachmentId(attachmentId);
      // Any other asset is something Agents does not keep.
      if (visual === undefined) throw new PageNotKeptError();
      return missingUnless(async () => {
        // Asked as this person, so a thread they may not read has no visuals for them.
        const listed = (await options.call("visuals.list", {
          threadId: visual.threadId,
        })) as {
          visuals: { id: string }[];
        };
        if (!listed.visuals.some((one) => one.id === visual.id))
          throw new Error("no such visual");
        return sign("visual", visual.threadId, visual.id);
      });
    },
  };
}
