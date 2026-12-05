// agents: a place for the bytes of a file a person attaches to a draft, and letting go of one
// they took off it: `@bb-box/agents-client`'s `createUploads` (`uploads.place`, `uploads.delete`),
// made by the page for the person signed in.
import type { UploadPlace, Uploads } from "@bb-box/agents-client/uploads";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "@bb-box/agents-shared/types";

import { thisPage } from "../page";

let uploadsStore: Promise<Uploads | undefined> | undefined;

function uploads(): Promise<Uploads | undefined> {
  if (uploadsStore !== undefined) return uploadsStore;
  if (typeof window === "undefined" || window.location === undefined) {
    return Promise.resolve(undefined);
  }
  uploadsStore = thisPage()
    .uploads()
    .catch(() => undefined);
  // Signed out (or not yet known): asked again next time.
  void uploadsStore.then((made) => {
    if (made === undefined) uploadsStore = undefined;
  });
  return uploadsStore;
}

/** What is about to be uploaded: a picture (no `type`) or any other file. */
export interface UploadRequest {
  readonly type?: "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  /** Made only to be saved by its link (`saveMade`): the server lets it go after an hour. */
  readonly brief?: boolean;
}

const nonBlank = (value: string, max: number) =>
  value.trim().length > 0 && value.length <= max;

/**
 * Whether an upload is one a message may carry: a name, a kind, at least a byte and no more than
 * a message's picture or file may be. What is refused gets no place.
 */
export function uploadAllowed(upload: UploadRequest): boolean {
  if (!nonBlank(upload.name, 255) || !Number.isInteger(upload.sizeBytes))
    return false;
  if (upload.sizeBytes < 1) return false;
  if (upload.type === "file") {
    return (
      nonBlank(upload.mimeType, 100) &&
      upload.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES
    );
  }
  return (
    (
      PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES as ReadonlyArray<string>
    ).includes(upload.mimeType) &&
    upload.sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
  );
}

/** A place to post the upload's bytes to; refused when the upload may not be made. */
export async function placeUpload(upload: UploadRequest): Promise<UploadPlace> {
  if (!uploadAllowed(upload)) throw new Error("That file cannot be attached.");
  const made = await uploads();
  if (made === undefined) throw new Error("You are signed out. Sign in again.");
  return made.place(
    upload.sizeBytes,
    upload.mimeType,
    upload.name,
    upload.brief === true ? { brief: true } : undefined,
  );
}

/** Let go of an upload of the person's (one taken off a draft, or not wanted after all). */
export function deleteUpload(attachmentId: string): void {
  void uploads().then((made) => made?.remove(attachmentId));
}
