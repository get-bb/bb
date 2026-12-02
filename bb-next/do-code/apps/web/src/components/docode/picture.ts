/**
 * do-code: a picture a person chose, made ready to send: the middle square of it, 256 pixels a
 * side, as WebP (JPEG where the browser cannot write WebP), base64. The server takes at most
 * 256 kB, which a picture this size never comes near.
 */

export const PICTURE_SIZE = 256;

export interface PreparedPicture {
  readonly mimeType: "image/webp" | "image/jpeg";
  /** The image's bytes, base64. */
  readonly data: string;
}

/** Where the middle square of an image of this size lies. */
export function middleSquare(width: number, height: number) {
  const side = Math.min(width, height);
  return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), side };
}

const blobOf = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.88));

const base64Of = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("The picture could not be read."));
    reader.readAsDataURL(blob);
  });

export async function preparePicture(file: Blob): Promise<PreparedPicture> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That file is not a picture this browser can open.");
  }
  const { x, y, side } = middleSquare(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = PICTURE_SIZE;
  canvas.height = PICTURE_SIZE;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("This browser cannot draw the picture.");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, x, y, side, side, 0, 0, PICTURE_SIZE, PICTURE_SIZE);
  bitmap.close();
  // A browser that cannot write WebP writes PNG instead: then JPEG, which every one can.
  const webp = await blobOf(canvas, "image/webp");
  if (webp?.type === "image/webp") return { mimeType: "image/webp", data: await base64Of(webp) };
  // JPEG has no clear pixels: what was clear goes white, not black.
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, PICTURE_SIZE, PICTURE_SIZE);
  const jpeg = await blobOf(canvas, "image/jpeg");
  if (jpeg === null) throw new Error("This browser cannot save the picture.");
  return { mimeType: "image/jpeg", data: await base64Of(jpeg) };
}
