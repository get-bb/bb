import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { pictureType } from "./picture-type.js";

export interface ImageLimits {
  maxEdge: number;
  maxPixels: number;
  maxBytes: number;
}

export interface ShrunkImage {
  bytes: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  from: { mimeType: string; width: number; height: number; bytes: number };
}

export const IMAGE_MAX_EDGE = 1568;
export const IMAGE_MAX_PIXELS = 1_150_000;
export const MAX_DECODE_PIXELS = 25_000_000;
export const PROVIDER_MAX_EDGE = 8000;

const JPEG_QUALITIES = [80, 70, 60, 50] as const;
const MIN_EDGE = 256;

interface Header {
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  orientation: number;
}

export function imageHeader(bytes: Uint8Array): Header | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length >= 24 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  ) {
    return {
      mimeType: "image/png",
      width: view.getUint32(16),
      height: view.getUint32(20),
      orientation: 1,
    };
  }
  if (
    bytes.length < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[2] !== 0xff
  ) {
    return undefined;
  }
  let orientation = 1;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      return undefined;
    }
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      return undefined;
    }
    const length = view.getUint16(offset + 2);
    const start = offset + 4;
    if (marker === 0xe1) {
      orientation =
        exifOrientation(view, start, start + length - 2) ?? orientation;
    }
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (start + 5 > bytes.length) {
        return undefined;
      }
      return {
        mimeType: "image/jpeg",
        height: view.getUint16(start + 1),
        width: view.getUint16(start + 3),
        orientation,
      };
    }
    offset = start + length - 2;
  }
  return undefined;
}

function exifOrientation(
  view: DataView,
  start: number,
  end: number,
): number | undefined {
  const last = Math.min(end, view.byteLength);
  if (
    last - start < 14 ||
    view.getUint32(start) !== 0x45786966 ||
    view.getUint16(start + 4) !== 0
  ) {
    return undefined;
  }
  const tiff = start + 6;
  const little = view.getUint16(tiff) === 0x4949;
  if (!little && view.getUint16(tiff) !== 0x4d4d) {
    return undefined;
  }
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > last) {
    return undefined;
  }
  const entries = view.getUint16(ifd, little);
  for (let index = 0; index < entries; index++) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > last) {
      return undefined;
    }
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : undefined;
    }
  }
  return undefined;
}

export function pictureSize(
  bytes: Uint8Array,
): { width: number; height: number } | null {
  const header = imageHeader(bytes);
  if (header !== undefined) {
    return header.orientation >= 5
      ? { width: header.height, height: header.width }
      : { width: header.width, height: header.height };
  }
  const type = pictureType(bytes);
  const at = (index: number) => bytes[index] ?? 0;
  if (type === "image/gif" && bytes.length >= 10) {
    return { width: at(6) | (at(7) << 8), height: at(8) | (at(9) << 8) };
  }
  if (type !== "image/webp" || bytes.length < 30) {
    return null;
  }
  const chunk = String.fromCharCode(at(12), at(13), at(14), at(15));
  if (chunk === "VP8 ") {
    return {
      width: (at(26) | (at(27) << 8)) & 0x3fff,
      height: (at(28) | (at(29) << 8)) & 0x3fff,
    };
  }
  if (chunk === "VP8L") {
    return {
      width: 1 + (((at(22) & 0x3f) << 8) | at(21)),
      height: 1 + (((at(24) & 0x0f) << 10) | (at(23) << 2) | (at(22) >> 6)),
    };
  }
  if (chunk === "VP8X") {
    return {
      width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)),
      height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)),
    };
  }
  return null;
}

export function fittedSize(
  width: number,
  height: number,
  limits: Pick<ImageLimits, "maxEdge" | "maxPixels">,
): { width: number; height: number } {
  const scale = Math.min(
    1,
    limits.maxEdge / Math.max(width, height),
    Math.sqrt(limits.maxPixels / (width * height)),
  );
  if (scale >= 1) {
    return { width, height };
  }
  return {
    width: Math.max(1, Math.min(limits.maxEdge, Math.floor(width * scale))),
    height: Math.max(1, Math.min(limits.maxEdge, Math.floor(height * scale))),
  };
}

export function prepareImage(
  bytes: Uint8Array,
  limits: ImageLimits,
): ShrunkImage | undefined {
  const header = imageHeader(bytes);
  if (header === undefined || header.width === 0 || header.height === 0) {
    return undefined;
  }
  if (header.width * header.height > MAX_DECODE_PIXELS) {
    return undefined;
  }
  const turned = header.orientation >= 5;
  const shown = turned
    ? { width: header.height, height: header.width }
    : { width: header.width, height: header.height };
  const from = { mimeType: header.mimeType, ...shown, bytes: bytes.length };
  const target = fittedSize(shown.width, shown.height, limits);
  const asItIs =
    target.width === shown.width &&
    target.height === shown.height &&
    header.orientation === 1 &&
    bytes.length <= limits.maxBytes
      ? { bytes, mimeType: header.mimeType, ...shown, from }
      : undefined;
  if (asItIs !== undefined && header.mimeType === "image/jpeg") {
    return asItIs;
  }

  let decoded: { width: number; height: number; data: Uint8Array };
  try {
    decoded =
      header.mimeType === "image/png"
        ? PNG.sync.read(
            Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          )
        : jpeg.decode(bytes, {
            useTArray: true,
            formatAsRGBA: true,
            maxResolutionInMP: MAX_DECODE_PIXELS / 1_000_000,
          });
  } catch {
    return undefined;
  }
  if (decoded.width !== header.width || decoded.height !== header.height) {
    return undefined;
  }
  const alpha = hasTransparency(decoded.data);
  if (alpha && asItIs !== undefined) {
    return asItIs;
  }

  let made: ShrunkImage | undefined;
  for (let size = target; ;) {
    const qualities =
      asItIs === undefined ? JPEG_QUALITIES : JPEG_QUALITIES.slice(0, 1);
    made = encodeAt(
      decoded,
      header.orientation,
      size,
      alpha,
      limits.maxBytes,
      from,
      qualities,
    );
    if (made !== undefined || asItIs !== undefined) {
      break;
    }
    const smaller = {
      width: Math.max(1, Math.floor(size.width * 0.75)),
      height: Math.max(1, Math.floor(size.height * 0.75)),
    };
    if (Math.max(smaller.width, smaller.height) < MIN_EDGE) {
      break;
    }
    size = smaller;
  }
  if (
    asItIs !== undefined &&
    (made === undefined || asItIs.bytes.length <= made.bytes.length)
  ) {
    return asItIs;
  }
  return made;
}

function encodeAt(
  decoded: { width: number; height: number; data: Uint8Array },
  orientation: number,
  size: { width: number; height: number },
  alpha: boolean,
  maxBytes: number,
  from: ShrunkImage["from"],
  qualities: readonly number[],
): ShrunkImage | undefined {
  const stored =
    orientation >= 5 ? { width: size.height, height: size.width } : size;
  let pixels =
    stored.width === decoded.width && stored.height === decoded.height
      ? decoded.data
      : downscale(
          decoded.data,
          decoded.width,
          decoded.height,
          stored.width,
          stored.height,
          alpha,
        );
  if (orientation !== 1) {
    pixels = orient(pixels, stored.width, stored.height, orientation);
  }

  if (alpha) {
    const png = new PNG({ width: size.width, height: size.height });
    png.data = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    const encoded = PNG.sync.write(png, { colorType: 6 });
    if (encoded.length <= maxBytes) {
      return { bytes: encoded, mimeType: "image/png", ...size, from };
    }
    pixels = onWhite(pixels);
  }
  for (const quality of qualities) {
    const encoded = jpeg.encode(
      { width: size.width, height: size.height, data: pixels },
      quality,
    ).data;
    if (encoded.length <= maxBytes) {
      return { bytes: encoded, mimeType: "image/jpeg", ...size, from };
    }
  }
  return undefined;
}

function onWhite(data: Uint8Array): Uint8Array {
  const result = new Uint8Array(data.length);
  for (let index = 0; index < data.length; index += 4) {
    const opacity = (data[index + 3] ?? 0) / 255;
    for (let channel = 0; channel < 3; channel++) {
      result[index + channel] = Math.round(
        (data[index + channel] ?? 0) * opacity + 255 * (1 - opacity),
      );
    }
    result[index + 3] = 255;
  }
  return result;
}

function hasTransparency(data: Uint8Array): boolean {
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== 255) {
      return true;
    }
  }
  return false;
}

function coverage(
  from: number,
  to: number,
): { start: number; weights: Float32Array }[] {
  const ratio = from / to;
  const spans: { start: number; weights: Float32Array }[] = [];
  for (let index = 0; index < to; index++) {
    const left = index * ratio;
    const right = Math.min(from, left + ratio);
    const start = Math.floor(left);
    const end = Math.min(from, Math.ceil(right));
    const weights = new Float32Array(end - start);
    for (let source = start; source < end; source++) {
      weights[source - start] =
        (Math.min(right, source + 1) - Math.max(left, source)) / ratio;
    }
    spans.push({ start, weights });
  }
  return spans;
}

export function downscale(
  data: Uint8Array,
  width: number,
  height: number,
  toWidth: number,
  toHeight: number,
  alpha: boolean,
): Uint8Array {
  const across = coverage(width, toWidth);
  const down = coverage(height, toHeight);
  const rows = new Float32Array(toWidth * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < toWidth; x++) {
      const span = across[x];
      if (span === undefined) {
        continue;
      }
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < span.weights.length; k++) {
        const at = row + (span.start + k) * 4;
        const weight = span.weights[k] ?? 0;
        const opacity = alpha ? (data[at + 3] ?? 0) / 255 : 1;
        r += (data[at] ?? 0) * weight * opacity;
        g += (data[at + 1] ?? 0) * weight * opacity;
        b += (data[at + 2] ?? 0) * weight * opacity;
        a += (data[at + 3] ?? 0) * weight;
      }
      const out = (y * toWidth + x) * 4;
      rows[out] = r;
      rows[out + 1] = g;
      rows[out + 2] = b;
      rows[out + 3] = a;
    }
  }
  const result = new Uint8Array(toWidth * toHeight * 4);
  for (let y = 0; y < toHeight; y++) {
    const span = down[y];
    if (span === undefined) {
      continue;
    }
    for (let x = 0; x < toWidth; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < span.weights.length; k++) {
        const at = ((span.start + k) * toWidth + x) * 4;
        const weight = span.weights[k] ?? 0;
        r += (rows[at] ?? 0) * weight;
        g += (rows[at + 1] ?? 0) * weight;
        b += (rows[at + 2] ?? 0) * weight;
        a += (rows[at + 3] ?? 0) * weight;
      }
      const unweight = alpha ? (a > 0 ? 255 / a : 0) : 1;
      const out = (y * toWidth + x) * 4;
      result[out] = Math.min(255, Math.round(r * unweight));
      result[out + 1] = Math.min(255, Math.round(g * unweight));
      result[out + 2] = Math.min(255, Math.round(b * unweight));
      result[out + 3] = Math.round(a);
    }
  }
  return result;
}

export function orient(
  data: Uint8Array,
  width: number,
  height: number,
  orientation: number,
): Uint8Array {
  const turned = orientation >= 5;
  const outWidth = turned ? height : width;
  const outHeight = turned ? width : height;
  const result = new Uint8Array(data.length);
  const aligned = data.byteOffset % 4 === 0 ? data : data.slice();
  const words = new Uint32Array(
    aligned.buffer,
    aligned.byteOffset,
    aligned.byteLength / 4,
  );
  const out = new Uint32Array(result.buffer);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      let sx: number;
      let sy: number;
      switch (orientation) {
        case 2:
          sx = width - 1 - x;
          sy = y;
          break;
        case 3:
          sx = width - 1 - x;
          sy = height - 1 - y;
          break;
        case 4:
          sx = x;
          sy = height - 1 - y;
          break;
        case 5:
          sx = y;
          sy = x;
          break;
        case 6:
          sx = y;
          sy = height - 1 - x;
          break;
        case 7:
          sx = width - 1 - y;
          sy = height - 1 - x;
          break;
        case 8:
          sx = width - 1 - y;
          sy = x;
          break;
        default:
          sx = x;
          sy = y;
      }
      out[y * outWidth + x] = words[sy * width + sx] ?? 0;
    }
  }
  return result;
}

export interface PicturePrepared {
  mimeType: string;
  width: number | null;
  height: number | null;
  shown: ShrunkImage | null;
  refusal: string | null;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function preparePicture(
  bytes: Uint8Array,
  limits: ImageLimits | null,
): PicturePrepared | null {
  const mimeType = pictureType(bytes);
  if (mimeType === null) {
    return null;
  }
  const size = pictureSize(bytes);
  const described = {
    mimeType,
    width: size?.width ?? null,
    height: size?.height ?? null,
  };
  if (limits === null) {
    return { ...described, shown: null, refusal: null };
  }
  const refused = (refusal: string): PicturePrepared => ({
    ...described,
    shown: null,
    refusal,
  });
  if (mimeType === "image/png" || mimeType === "image/jpeg") {
    if (size !== null && size.width * size.height > MAX_DECODE_PIXELS) {
      return refused(
        `It has ${size.width}x${size.height} pixels, more than the ${MAX_DECODE_PIXELS / 1_000_000} million that can be made smaller on the machine.`,
      );
    }
    const shown = prepareImage(bytes, limits);
    return shown === undefined
      ? refused(
          "It could not be decoded and made small enough to show; the file may be damaged or in a form this reader does not take.",
        )
      : { ...described, shown, refusal: null };
  }
  if (bytes.length > limits.maxBytes) {
    return refused(
      `It is ${megabytes(bytes.length)}, over the ${megabytes(limits.maxBytes)} a picture may be, and a ${mimeType === "image/gif" ? "GIF" : "WebP"} is not made smaller.`,
    );
  }
  if (size !== null && Math.max(size.width, size.height) > PROVIDER_MAX_EDGE) {
    return refused(
      `It is ${size.width}x${size.height} pixels, over the ${PROVIDER_MAX_EDGE} pixels a side model providers take, and a ${mimeType === "image/gif" ? "GIF" : "WebP"} is not made smaller.`,
    );
  }
  return {
    ...described,
    shown: {
      bytes,
      mimeType,
      width: size?.width ?? 0,
      height: size?.height ?? 0,
      from: {
        mimeType,
        width: size?.width ?? 0,
        height: size?.height ?? 0,
        bytes: bytes.length,
      },
    },
    refusal: null,
  };
}
