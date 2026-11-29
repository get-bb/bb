import { deflateSync } from "node:zlib";
import decodeHeif from "heic-decode";
import jpeg from "jpeg-js";
import UTIF from "utif2";

export type ConvertibleImageFormat = "heif" | "tiff" | "bmp";

export interface ConvertedImage {
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: "image/jpeg" | "image/png";
  extension: ".jpg" | ".png";
}

interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export class ImageConversionError extends Error {}

export const MAX_CONVERTED_IMAGE_PIXELS = 64_000_000;

const JPEG_QUALITY = 90;

const CONVERTIBLE_IMAGE_MIME_TYPES = new Map<string, ConvertibleImageFormat>([
  ["image/heic", "heif"],
  ["image/heic-sequence", "heif"],
  ["image/heif", "heif"],
  ["image/heif-sequence", "heif"],
  ["image/tiff", "tiff"],
  ["image/tiff-fx", "tiff"],
  ["image/bmp", "bmp"],
  ["image/x-bmp", "bmp"],
  ["image/x-ms-bmp", "bmp"],
]);

export function convertibleImageFormat(
  mimeType: string,
): ConvertibleImageFormat | null {
  const normalized = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return CONVERTIBLE_IMAGE_MIME_TYPES.get(normalized) ?? null;
}

export async function convertImageForProviders(
  bytes: Uint8Array,
  format: ConvertibleImageFormat,
): Promise<ConvertedImage> {
  const image = await decodeImage(bytes, format);
  if (hasTransparency(image)) {
    return {
      bytes: encodePng(image),
      mimeType: "image/png",
      extension: ".png",
    };
  }
  const encoded = jpeg.encode(
    {
      data: Buffer.from(
        image.data.buffer,
        image.data.byteOffset,
        image.data.byteLength,
      ),
      width: image.width,
      height: image.height,
    },
    JPEG_QUALITY,
  );
  return {
    bytes: new Uint8Array(encoded.data),
    mimeType: "image/jpeg",
    extension: ".jpg",
  };
}

async function decodeImage(
  bytes: Uint8Array,
  format: ConvertibleImageFormat,
): Promise<RgbaImage> {
  switch (format) {
    case "heif":
      return decodeHeifImage(bytes);
    case "tiff":
      return decodeTiffImage(bytes);
    case "bmp":
      return decodeBmpImage(bytes);
  }
}

async function decodeHeifImage(bytes: Uint8Array): Promise<RgbaImage> {
  const image = await decodeHeif({ buffer: bytes }).catch((error: unknown) => {
    throw new ImageConversionError(
      error instanceof Error ? error.message : "HEIF decoding failed",
    );
  });
  return checkedImage(
    image.width,
    image.height,
    new Uint8Array(
      image.data.buffer,
      image.data.byteOffset,
      image.data.byteLength,
    ),
  );
}

function decodeTiffImage(bytes: Uint8Array): RgbaImage {
  try {
    const buffer = Buffer.from(bytes);
    const ifds = UTIF.decode(buffer);
    const page = ifds[0];
    if (!page) throw new ImageConversionError("TIFF has no image");
    UTIF.decodeImage(buffer, page);
    checkedDimensions(page.width, page.height);
    return checkedImage(page.width, page.height, UTIF.toRGBA8(page));
  } catch (error) {
    if (error instanceof ImageConversionError) throw error;
    throw new ImageConversionError(
      error instanceof Error ? error.message : "TIFF decoding failed",
    );
  }
}

const BMP_FILE_HEADER_BYTES = 14;
const BI_RGB = 0;
const BI_BITFIELDS = 3;
const BI_ALPHABITFIELDS = 6;

function decodeBmpImage(bytes: Uint8Array): RgbaImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.byteLength < BMP_FILE_HEADER_BYTES + 12 ||
    view.getUint16(0) !== 0x424d
  ) {
    throw new ImageConversionError("Not a BMP image");
  }
  const pixelOffset = view.getUint32(10, true);
  const headerSize = view.getUint32(BMP_FILE_HEADER_BYTES, true);
  if (headerSize < 40) {
    throw new ImageConversionError("Unsupported BMP header");
  }
  if (bytes.byteLength < BMP_FILE_HEADER_BYTES + headerSize) {
    throw new ImageConversionError("Truncated BMP header");
  }
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bitsPerPixel = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  checkedDimensions(width, height);

  const masks = readBmpMasks(view, headerSize, bitsPerPixel, compression);
  const palette =
    bitsPerPixel <= 8 ? readBmpPalette(view, headerSize, bitsPerPixel) : null;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 32) * 4;
  if (pixelOffset + rowBytes * height > bytes.byteLength) {
    throw new ImageConversionError("Truncated BMP pixel data");
  }

  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const row = pixelOffset + (topDown ? y : height - 1 - y) * rowBytes;
    for (let x = 0; x < width; x += 1) {
      const out = (y * width + x) * 4;
      if (palette) {
        const bitOffset = x * bitsPerPixel;
        const byte = bytes[row + (bitOffset >> 3)] ?? 0;
        const index =
          (byte >> (8 - bitsPerPixel - (bitOffset & 7))) &
          ((1 << bitsPerPixel) - 1);
        const color = palette[index] ?? 0;
        data[out] = (color >> 16) & 0xff;
        data[out + 1] = (color >> 8) & 0xff;
        data[out + 2] = color & 0xff;
        data[out + 3] = 0xff;
      } else if (masks) {
        const pixel =
          bitsPerPixel === 16
            ? view.getUint16(row + x * 2, true)
            : view.getUint32(row + x * 4, true);
        data[out] = maskedChannel(pixel, masks.red);
        data[out + 1] = maskedChannel(pixel, masks.green);
        data[out + 2] = maskedChannel(pixel, masks.blue);
        data[out + 3] =
          masks.alpha === 0 ? 0xff : maskedChannel(pixel, masks.alpha);
      } else {
        const offset = row + x * 3;
        data[out] = bytes[offset + 2] ?? 0;
        data[out + 1] = bytes[offset + 1] ?? 0;
        data[out + 2] = bytes[offset] ?? 0;
        data[out + 3] = 0xff;
      }
    }
  }
  return { width, height, data };
}

interface BmpMasks {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

function readBmpMasks(
  view: DataView,
  headerSize: number,
  bitsPerPixel: number,
  compression: number,
): BmpMasks | null {
  if (bitsPerPixel <= 8 || bitsPerPixel === 24) {
    if (compression !== BI_RGB) {
      throw new ImageConversionError("Compressed BMP images are not supported");
    }
    return null;
  }
  if (bitsPerPixel !== 16 && bitsPerPixel !== 32) {
    throw new ImageConversionError(`Unsupported BMP bit depth ${bitsPerPixel}`);
  }
  if (compression === BI_RGB) {
    return bitsPerPixel === 16
      ? { red: 0x7c00, green: 0x03e0, blue: 0x001f, alpha: 0 }
      : { red: 0x00ff0000, green: 0x0000ff00, blue: 0x000000ff, alpha: 0 };
  }
  if (compression !== BI_BITFIELDS && compression !== BI_ALPHABITFIELDS) {
    throw new ImageConversionError("Compressed BMP images are not supported");
  }
  const maskOffset = BMP_FILE_HEADER_BYTES + 40;
  const hasAlphaMask = headerSize >= 56 || compression === BI_ALPHABITFIELDS;
  return {
    red: view.getUint32(maskOffset, true),
    green: view.getUint32(maskOffset + 4, true),
    blue: view.getUint32(maskOffset + 8, true),
    alpha: hasAlphaMask ? view.getUint32(maskOffset + 12, true) : 0,
  };
}

function readBmpPalette(
  view: DataView,
  headerSize: number,
  bitsPerPixel: number,
): number[] {
  if (![1, 4, 8].includes(bitsPerPixel)) {
    throw new ImageConversionError(`Unsupported BMP bit depth ${bitsPerPixel}`);
  }
  const declared = view.getUint32(46, true);
  const count = declared === 0 ? 1 << bitsPerPixel : declared;
  const start = BMP_FILE_HEADER_BYTES + headerSize;
  if (start + count * 4 > view.byteLength) {
    throw new ImageConversionError("Truncated BMP palette");
  }
  return Array.from(
    { length: count },
    (_, index) => view.getUint32(start + index * 4, true) & 0xffffff,
  );
}

function maskedChannel(pixel: number, mask: number): number {
  if (mask === 0) return 0;
  const lowBit = 31 - Math.clz32(mask & -mask);
  const bits = 32 - Math.clz32(mask >>> lowBit);
  const value = (pixel & mask) >>> lowBit;
  return bits >= 8
    ? value >>> (bits - 8)
    : Math.round((value * 0xff) / ((1 << bits) - 1));
}

function checkedDimensions(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new ImageConversionError("Image has no pixels");
  }
  if (width * height > MAX_CONVERTED_IMAGE_PIXELS) {
    throw new ImageConversionError(
      `Image is ${width}x${height}, over the ${MAX_CONVERTED_IMAGE_PIXELS / 1_000_000} megapixel conversion limit`,
    );
  }
}

function checkedImage(
  width: number,
  height: number,
  data: Uint8Array,
): RgbaImage {
  checkedDimensions(width, height);
  if (data.byteLength !== width * height * 4) {
    throw new ImageConversionError("Decoded image has the wrong size");
  }
  return { width, height, data };
}

function hasTransparency(image: RgbaImage): boolean {
  for (let index = 3; index < image.data.length; index += 4) {
    if (image.data[index] !== 0xff) return true;
  }
  return false;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(chunks: Uint8Array[]): number {
  let crc = 0xffffffff;
  for (const chunk of chunks) {
    for (const byte of chunk) {
      crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, payload: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "latin1");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.byteLength);
  const footer = Buffer.alloc(4);
  footer.writeUInt32BE(crc32([typeBytes, payload]));
  return Buffer.concat([header, typeBytes, payload, footer]);
}

function encodePng(image: RgbaImage): Uint8Array<ArrayBuffer> {
  const stride = image.width * 4;
  const scanlines = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y += 1) {
    const target = y * (stride + 1);
    scanlines[target] = 0;
    scanlines.set(
      image.data.subarray(y * stride, (y + 1) * stride),
      target + 1,
    );
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}
