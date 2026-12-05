// Files on a message. The page uploads what a person attaches before the message is sent
// (`@bb-box/agents-client/uploads`: a place from `uploads.place`, the bytes posted there) and then
// names the upload by its id in the message's attachments. That is how every attachment
// travels, pictures included.
//
// The upload, until the message goes, is the person's own on the gateway (the `uploads`
// operations). A picture is read back and sent with the message, as the backend takes
// pictures (`threads.send`'s `images`). Any other file is named in the message (`files`), and
// the thread takes its bytes into its own keeping: the agent is told of it and puts it on a
// machine when it wants to open it.
import {
  MAX_MESSAGE_FILES,
  MAX_MESSAGE_IMAGE_CHARS,
  MAX_MESSAGE_IMAGES,
  MESSAGE_IMAGE_TYPES,
  type MessageFile,
  type MessageImage,
  isUploadId,
  uploadKey,
} from "@bb-box/agents-protocol";
import { runCall } from "./calls.ts";
import type { Viewer } from "./viewer.ts";

export { isUploadId, uploadKey };

/** An upload as the gateway tells of it (`uploads.about`). */
export type UploadAbout = {
  size: number;
  contentType: string | null;
  uploadedAt: number;
};

/** The person's own uploads, as the gateway keeps them: the `uploads` operations. */
export type UploadsBackend = {
  about(viewer: Viewer, id: string): Promise<UploadAbout | undefined>;
  /** The upload with its bytes in base64, or undefined. */
  read(
    viewer: Viewer,
    id: string,
  ): Promise<(UploadAbout & { data: string }) | undefined>;
  delete(viewer: Viewer, id: string): Promise<void>;
};

/** The `uploads` operations, asked as the person. */
export const gatewayUploads: UploadsBackend = {
  about: async (viewer, id) =>
    (
      (await runCall(viewer, { op: "uploads.about", input: { id } })) as {
        upload: UploadAbout | null;
      }
    ).upload ?? undefined,
  read: async (viewer, id) =>
    (
      (await runCall(viewer, { op: "uploads.read", input: { id } })) as {
        upload: (UploadAbout & { data: string }) | null;
      }
    ).upload ?? undefined,
  delete: async (viewer, id) => {
    await runCall(viewer, { op: "uploads.delete", input: { id } });
  },
};

/** What a message's attachments come to for the backend, and what to drop once it has them. */
export type SentAttachments = {
  images?: MessageImage[];
  files?: MessageFile[];
  /** Call when the message was taken: the pictures' uploads are not needed again. */
  sent(): Promise<void>;
};

export type Uploads = {
  /**
   * A message's attachments that were uploaded, as the backend takes them. Throws, in words a
   * person can read, when one is missing or they are too many or too large together.
   */
  attached(
    viewer: Viewer,
    attachments: readonly {
      type: string;
      id?: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
    }[],
  ): Promise<SentAttachments>;
};

export function createUploads(
  backend: UploadsBackend = gatewayUploads,
): Uploads {
  return {
    async attached(viewer, attachments) {
      const images: MessageImage[] = [];
      const files: MessageFile[] = [];
      const spent: string[] = [];
      let chars = 0;
      for (const attachment of attachments) {
        const id = attachment.id ?? "";
        if (!isUploadId(id)) continue;
        if (attachment.type === "image") {
          // Said too large by its size before it is read: pictures are held whole, as base64.
          const about = await backend.about(viewer, id);
          if (
            about !== undefined &&
            chars + 4 * Math.ceil(about.size / 3) > MAX_MESSAGE_IMAGE_CHARS
          ) {
            throw new Error(
              "Those pictures are too large to send together. Send fewer, or smaller ones.",
            );
          }
          if (images.length >= MAX_MESSAGE_IMAGES) {
            throw new Error(
              `A message can carry up to ${MAX_MESSAGE_IMAGES} pictures.`,
            );
          }
          const stored =
            about === undefined ? undefined : await backend.read(viewer, id);
          if (stored === undefined) {
            throw new Error(
              `"${attachment.name}" did not arrive. Attach it again and send once more.`,
            );
          }
          const mimeType = (
            stored.contentType ?? attachment.mimeType
          ).toLowerCase();
          if (!(MESSAGE_IMAGE_TYPES as readonly string[]).includes(mimeType)) {
            throw new Error("A picture must be a PNG, JPEG, WebP or GIF.");
          }
          const data = stored.data;
          chars += data.length;
          images.push({ mimeType, data });
          spent.push(id);
          continue;
        }
        // Any other kind is a file: one a newer client names some other way is one too.
        const stored = await backend.about(viewer, id);
        if (stored === undefined) {
          throw new Error(
            `"${attachment.name}" is no longer on the server. Attach it again and send once more.`,
          );
        }
        files.push({
          id,
          name: attachment.name,
          mimeType: stored.contentType ?? attachment.mimeType,
          size: stored.size,
        });
      }
      if (images.length > MAX_MESSAGE_IMAGES) {
        throw new Error(
          `A message can carry up to ${MAX_MESSAGE_IMAGES} pictures.`,
        );
      }
      if (chars > MAX_MESSAGE_IMAGE_CHARS) {
        throw new Error(
          "Those pictures are too large to send together. Send fewer, or smaller ones.",
        );
      }
      if (files.length > MAX_MESSAGE_FILES) {
        throw new Error(
          `A message can carry up to ${MAX_MESSAGE_FILES} files.`,
        );
      }
      return {
        ...(images.length === 0 ? {} : { images }),
        ...(files.length === 0 ? {} : { files }),
        sent: async () => {
          await Promise.all(
            spent.map((id) => backend.delete(viewer, id).catch(() => {})),
          );
        },
      };
    },
  };
}
