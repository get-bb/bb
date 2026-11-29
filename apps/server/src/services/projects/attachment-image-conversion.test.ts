import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { describe, expect, it } from "vitest";
import {
  convertImageForProviders,
  convertibleImageFormat,
  ImageConversionError,
  type ConvertibleImageFormat,
} from "./attachment-image-conversion.js";

const WIDTH = 16;
const HEIGHT = 12;

async function fixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(
    await readFile(
      new URL(`../../../test/fixtures/images/${name}`, import.meta.url),
    ),
  );
}

function decodePng(bytes: Uint8Array): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const buffer = Buffer.from(bytes);
  expect(buffer.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const idat: Buffer[] = [];
  for (let offset = 8; offset < buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    if (type === "IDAT")
      idat.push(buffer.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const scanlines = inflateSync(Buffer.concat(idat));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    data.set(
      scanlines.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)),
      y * width * 4,
    );
  }
  return { width, height, data };
}

function pixel(
  image: { width: number; data: Uint8Array },
  x: number,
  y: number,
): number[] {
  const offset = (y * image.width + x) * 4;
  return Array.from(image.data.subarray(offset, offset + 4));
}

function expectGradient(
  image: { width: number; height: number; data: Uint8Array },
  tolerance: number,
): void {
  expect([image.width, image.height]).toEqual([WIDTH, HEIGHT]);
  for (const [x, y] of [
    [0, 0],
    [15, 0],
    [0, 11],
    [9, 7],
  ] as const) {
    const [red, green, blue] = pixel(image, x, y);
    expect(Math.abs((red ?? 0) - x * 16)).toBeLessThanOrEqual(tolerance);
    expect(Math.abs((green ?? 0) - y * 20)).toBeLessThanOrEqual(tolerance);
    expect(Math.abs((blue ?? 0) - 128)).toBeLessThanOrEqual(tolerance);
  }
}

describe("convertibleImageFormat", () => {
  it.each([
    ["image/heic", "heif"],
    ["Image/HEIF; charset=binary", "heif"],
    ["image/heic-sequence", "heif"],
    ["image/tiff", "tiff"],
    ["image/bmp", "bmp"],
    ["image/x-ms-bmp", "bmp"],
  ])("maps %s to %s", (mimeType, format) => {
    expect(convertibleImageFormat(mimeType)).toBe(format);
  });

  it.each([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "",
    "application/octet-stream",
  ])("leaves %s alone", (mimeType) => {
    expect(convertibleImageFormat(mimeType)).toBeNull();
  });
});

describe("convertImageForProviders", () => {
  it.each<[string, ConvertibleImageFormat, number]>([
    ["opaque.heic", "heif", 24],
    ["opaque.tiff", "tiff", 6],
    ["opaque-24bit.bmp", "bmp", 6],
  ])(
    "converts opaque %s to a JPEG with the same pixels",
    async (name, format, tolerance) => {
      const converted = await convertImageForProviders(
        await fixture(name),
        format,
      );
      expect(converted).toMatchObject({
        mimeType: "image/jpeg",
        extension: ".jpg",
      });
      const decoded = jpeg.decode(converted.bytes, { useTArray: true });
      expectGradient(
        { width: decoded.width, height: decoded.height, data: decoded.data },
        tolerance,
      );
    },
  );

  it.each<[string, ConvertibleImageFormat, number]>([
    ["alpha.heic", "heif", 24],
    ["alpha-32bit.bmp", "bmp", 0],
  ])(
    "keeps the transparency of %s by converting it to PNG",
    async (name, format, tolerance) => {
      const converted = await convertImageForProviders(
        await fixture(name),
        format,
      );
      expect(converted).toMatchObject({
        mimeType: "image/png",
        extension: ".png",
      });
      const decoded = decodePng(converted.bytes);
      expectGradient(decoded, tolerance);
      expect(pixel(decoded, 0, 0)[3]).toBeLessThan(128);
      expect(pixel(decoded, 1, 0)[3]).toBe(255);
    },
  );

  it("reads a bottom-up 8-bit palette BMP", async () => {
    const converted = await convertImageForProviders(
      await fixture("palette-8bit.bmp"),
      "bmp",
    );
    const decoded = jpeg.decode(converted.bytes, { useTArray: true });
    const image = { width: decoded.width, data: decoded.data };
    const near = (actual: number[], expected: number[]) =>
      expected.forEach((value, index) =>
        expect(Math.abs((actual[index] ?? 0) - value)).toBeLessThanOrEqual(12),
      );
    near(pixel(image, 2, 2), [255, 0, 0]);
    near(pixel(image, 13, 2), [0, 255, 0]);
    near(pixel(image, 2, 9), [0, 0, 255]);
    near(pixel(image, 13, 9), [255, 255, 255]);
  });

  it.each<[ConvertibleImageFormat, Uint8Array]>([
    ["heif", new TextEncoder().encode("not a heic file at all")],
    ["tiff", new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0xff, 0x7f])],
    ["bmp", new Uint8Array([0x42, 0x4d, 0, 0])],
  ])(
    "rejects corrupt %s input with an ImageConversionError",
    async (format, bytes) => {
      await expect(
        convertImageForProviders(bytes, format),
      ).rejects.toBeInstanceOf(ImageConversionError);
    },
  );

  it("refuses to allocate pixels for an image over the megapixel limit", async () => {
    const bytes = await fixture("opaque-24bit.bmp");
    const huge = new Uint8Array(bytes);
    const view = new DataView(huge.buffer);
    view.setInt32(18, 100_000, true);
    view.setInt32(22, 100_000, true);
    await expect(convertImageForProviders(huge, "bmp")).rejects.toThrow(
      /megapixel conversion limit/u,
    );
  });
});
