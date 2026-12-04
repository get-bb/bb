// do-code: saving a file the page made itself (a theme as JSON).
// Outside bb box's frame (a component's own test), by a `blob:` address of its bytes, as T3
// Code did. In the frame that save never reaches the disk in Firefox or WebKit: they load a
// `blob:` address as a frame, which the shell refuses (`frame-src 'self'`). There the bytes go up
// as one of the person's uploads, are saved by its link like any other file (`saveByLink`), and
// the upload is let go once the save has had time to begin. It is placed as `brief`, so one
// this page could not let go of (closed before the minute) is swept within the hour.
import { inFrame, SAVE_FRAME_KEPT_MS, saveByLink } from "../frame";
import { isPageMissing, linkOf } from "../state/pages";
import { deleteUpload, placeUpload } from "../state/uploads";
import { uploadBytes } from "./attachmentUploadQueue";

/** Said when the file was gone before its link was made. */
export const GONE_BEFORE_SAVED =
  "The file was gone before it could be saved. Try again.";

/** How long a `blob:` address is kept: revoked sooner, some browsers cut the save. */
const BLOB_KEPT_MS = 30_000;

export async function saveMade(
  name: string,
  contentType: string,
  contents: string,
): Promise<void> {
  const file = new File([contents], name, { type: contentType });
  if (!inFrame()) {
    const url = URL.createObjectURL(file);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), BLOB_KEPT_MS);
    return;
  }
  const place = await placeUpload({
    type: "file",
    name,
    mimeType: contentType,
    sizeBytes: file.size,
    brief: true,
  });
  try {
    await uploadBytes({
      url: place.url,
      file,
      mimeType: contentType,
      onProgress: () => {},
    }).done;
    const link = await linkOf({
      _tag: "attachment",
      attachmentId: place.id,
      disposition: "attachment",
    }).catch((error: unknown) => {
      // Gone between its upload and its link (deleted, or swept): the backend links nothing.
      if (isPageMissing(error)) throw new Error(GONE_BEFORE_SAVED);
      throw error;
    });
    saveByLink(new URL(link.url, window.location.href).href);
  } finally {
    setTimeout(() => deleteUpload(place.id), SAVE_FRAME_KEPT_MS);
  }
}
