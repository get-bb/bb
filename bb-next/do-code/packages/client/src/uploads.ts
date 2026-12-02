// Files a person attaches to a draft, before the message that takes them: the page asks the
// gateway for a place to post the bytes (`uploads.place`), posts them there (the gateway takes
// them: packages/server/src/uploads.ts), and names the upload by its id in the message's
// attachments. A file the person takes off the draft is let go (`uploads.delete`).
import { isUploadId, MAX_MESSAGE_FILE_BYTES } from "@do-code/protocol";

/** Where to post one upload's bytes: a path on the gateway's origin, signed for the person. */
export type UploadPlace = { readonly id: string; readonly url: string; readonly expiresAt: number };

export type Uploads = {
  /** A place for an upload of `sizeBytes` (said as at most a message's file may be). */
  place(sizeBytes: number): Promise<UploadPlace>;
  /** Let go of an upload of the person's; anything else, or a failure, is left alone. */
  remove(id: string): Promise<void>;
};

export function createUploads(options: {
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call: (op: string, input: Record<string, unknown>) => Promise<unknown>;
}): Uploads {
  return {
    async place(sizeBytes) {
      const place = (await options.call("uploads.place", {
        size: Math.min(sizeBytes, MAX_MESSAGE_FILE_BYTES),
      })) as UploadPlace;
      return { id: place.id, url: place.url, expiresAt: place.expiresAt };
    },
    async remove(id) {
      if (!isUploadId(id)) return;
      await options.call("uploads.delete", { id }).catch(() => {});
    },
  };
}
