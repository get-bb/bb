import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  downscale,
  fittedSize,
  imageHeader,
  orient,
  pictureSize,
  prepareImage,
  preparePicture,
} from "./pictures.js";

const LIMITS = { maxEdge: 1568, maxPixels: 1_150_000, maxBytes: 640 * 1024 };

function pixels(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number],
): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(paint(x, y), (y * width + x) * 4);
    }
  }
  return data;
}

function png(
  width: number,
  height: number,
  data: Uint8Array,
  colorType: 2 | 6 = 6,
): Uint8Array {
  const image = new PNG({ width, height });
  image.data = Buffer.from(data);
  return PNG.sync.write(image, { colorType });
}

function screenshot(width: number, height: number): Uint8Array {
  let seed = 7;
  const noise = () =>
    ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 16) % 64;
  return png(
    width,
    height,
    pixels(width, height, (x, y) =>
      y % 20 < 3 && x % 9 < 6
        ? [20, 20, 30, 255]
        : [180 + noise(), 160 + noise(), 140 + noise(), 255],
    ),
    2,
  );
}

function withOrientation(bytes: Uint8Array, orientation: number): Uint8Array {
  const tiff = [
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08,
    0x00,
    0x01,
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ];
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const length = payload.length + 2;
  const segment = [0xff, 0xe1, length >> 8, length & 0xff, ...payload];
  return Uint8Array.from([
    ...bytes.subarray(0, 2),
    ...segment,
    ...bytes.subarray(2),
  ]);
}

function gif(width: number, height: number, extra = 0): Uint8Array {
  const bytes = new Uint8Array(13 + extra);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  bytes.set([width & 0xff, width >> 8, height & 0xff, height >> 8], 6);
  return bytes;
}

function webp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(40);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8);
  const w = width - 1;
  const h = height - 1;
  bytes.set([w & 0xff, (w >> 8) & 0xff, w >> 16], 24);
  bytes.set([h & 0xff, (h >> 8) & 0xff, h >> 16], 27);
  return bytes;
}

describe("preparing a picture for a model", () => {
  it("reads what a picture is from its first bytes", () => {
    const shot = screenshot(40, 30);
    expect(imageHeader(shot)).toEqual({
      mimeType: "image/png",
      width: 40,
      height: 30,
      orientation: 1,
    });
    const photo = jpeg.encode(
      { width: 50, height: 20, data: pixels(50, 20, () => [1, 2, 3, 255]) },
      90,
    ).data;
    expect(imageHeader(photo)).toEqual({
      mimeType: "image/jpeg",
      width: 50,
      height: 20,
      orientation: 1,
    });
    expect(imageHeader(withOrientation(photo, 6))).toMatchObject({
      orientation: 6,
    });
    expect(
      imageHeader(new TextEncoder().encode("hello, this is not a picture")),
    ).toBeUndefined();
    expect(pictureSize(withOrientation(photo, 6))).toEqual({
      width: 20,
      height: 50,
    });
    expect(pictureSize(gif(300, 200))).toEqual({ width: 300, height: 200 });
    expect(pictureSize(webp(4000, 3000))).toEqual({
      width: 4000,
      height: 3000,
    });
  });

  it("keeps what a provider would keep: a long edge of 1568 and about 1.15 megapixels", () => {
    expect(fittedSize(1280, 760, LIMITS)).toEqual({ width: 1280, height: 760 });
    expect(fittedSize(4000, 1000, LIMITS)).toEqual({
      width: 1568,
      height: 392,
    });
    expect(fittedSize(1170, 1992, LIMITS)).toEqual({
      width: 821,
      height: 1399,
    });
    const { width, height } = fittedSize(1400, 1100, LIMITS);
    expect(width * height).toBeLessThanOrEqual(LIMITS.maxPixels);
    expect(width / height).toBeCloseTo(1400 / 1100, 2);
  });

  it("makes a screenshot a JPEG of the same size, several times smaller", () => {
    const shot = screenshot(1280, 760);
    const made = prepareImage(shot, LIMITS);
    expect(made).toMatchObject({
      mimeType: "image/jpeg",
      width: 1280,
      height: 760,
      from: {
        mimeType: "image/png",
        width: 1280,
        height: 760,
        bytes: shot.length,
      },
    });
    expect((made?.bytes.length ?? Infinity) * 2).toBeLessThan(shot.length);
    const back = jpeg.decode(made?.bytes ?? new Uint8Array(), {
      useTArray: true,
    });
    expect([back.width, back.height]).toEqual([1280, 760]);
  });

  it("scales a large picture down to what the model is shown", () => {
    const shot = screenshot(2400, 1800);
    const made = prepareImage(shot, LIMITS);
    expect(made?.mimeType).toBe("image/jpeg");
    expect(made).toMatchObject(fittedSize(2400, 1800, LIMITS));
    expect((made?.width ?? 0) * (made?.height ?? 0)).toBeLessThanOrEqual(
      LIMITS.maxPixels,
    );
    expect(made?.from).toMatchObject({ width: 2400, height: 1800 });
  });

  it("leaves a picture as it is where its own bytes are smaller", () => {
    const flat = png(
      300,
      200,
      pixels(300, 200, (x) =>
        x < 150 ? [255, 255, 255, 255] : [0, 90, 200, 255],
      ),
      2,
    );
    const made = prepareImage(flat, LIMITS);
    expect(made?.mimeType).toBe("image/png");
    expect(made?.bytes).toBe(flat);
    const photo = jpeg.encode(
      {
        width: 640,
        height: 480,
        data: pixels(640, 480, (x, y) => [x % 256, y % 256, 99, 255]),
      },
      95,
    ).data;
    expect(prepareImage(photo, LIMITS)?.bytes).toBe(photo);
  });

  it("keeps transparency, as a PNG", () => {
    const icon = png(
      64,
      64,
      pixels(64, 64, (x, y) => (x + y < 64 ? [255, 0, 0, 255] : [0, 0, 0, 0])),
    );
    expect(prepareImage(icon, LIMITS)?.bytes).toBe(icon);
    const large = png(
      3136,
      400,
      pixels(3136, 400, (x) => (x % 2 === 0 ? [0, 0, 255, 255] : [0, 0, 0, 0])),
    );
    const made = prepareImage(large, LIMITS);
    expect(made).toMatchObject({
      mimeType: "image/png",
      width: 1568,
      height: 200,
    });
    const back = PNG.sync.read(Buffer.from(made?.bytes ?? new Uint8Array()));
    expect([...back.data.subarray(0, 4)]).toEqual([0, 0, 255, 128]);
  });

  it("turns a photo the way its camera said", () => {
    const stored = pixels(40, 20, (x) =>
      x < 20 ? [255, 0, 0, 255] : [0, 0, 255, 255],
    );
    const photo = withOrientation(
      jpeg.encode({ width: 40, height: 20, data: stored }, 95).data,
      6,
    );
    const made = prepareImage(photo, LIMITS);
    expect(made).toMatchObject({
      mimeType: "image/jpeg",
      width: 20,
      height: 40,
    });
    expect(made?.from).toMatchObject({ width: 20, height: 40 });
    const back = jpeg.decode(made?.bytes ?? new Uint8Array(), {
      useTArray: true,
    });
    expect(back.data[0]).toBeGreaterThan(200);
    expect(back.data[39 * 20 * 4 + 2]).toBeGreaterThan(200);
  });

  it("makes a picture smaller still where that is what fits the bytes it may take", () => {
    const shot = screenshot(2880, 1800);
    const target = fittedSize(2880, 1800, LIMITS);
    const made = prepareImage(shot, { ...LIMITS, maxBytes: 60_000 });
    expect(made?.mimeType).toBe("image/jpeg");
    expect(made?.bytes.length).toBeLessThanOrEqual(60_000);
    expect(made?.width).toBeLessThan(target.width);
    expect((made?.width ?? 0) / (made?.height ?? 1)).toBeCloseTo(
      2880 / 1800,
      1,
    );
    expect(made?.from).toMatchObject({ width: 2880, height: 1800 });
  });

  it("lays a picture with transparency on white where it is too large as a PNG", () => {
    let seed = 3;
    const noise = () =>
      ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 16) %
      256;
    const shot = png(
      2200,
      1520,
      pixels(2200, 1520, (x, y) =>
        x < 40 || y < 40 ? [0, 0, 0, 60] : [noise(), noise(), noise(), 255],
      ),
    );
    const made = prepareImage(shot, LIMITS);
    expect(made).toMatchObject({
      mimeType: "image/jpeg",
      ...fittedSize(2200, 1520, LIMITS),
    });
    expect(made?.bytes.length).toBeLessThanOrEqual(LIMITS.maxBytes);
    const back = jpeg.decode(made?.bytes ?? new Uint8Array(), {
      useTArray: true,
    });
    expect(back.data[0]).toBeGreaterThan(150);
  });

  it("prepares nothing it cannot", () => {
    expect(
      prepareImage(new TextEncoder().encode("plain text"), LIMITS),
    ).toBeUndefined();
    const shot = screenshot(200, 100);
    expect(prepareImage(shot.subarray(0, 100), LIMITS)).toBeUndefined();
    expect(
      prepareImage(screenshot(1280, 760), { ...LIMITS, maxBytes: 1000 }),
    ).toBeUndefined();
    const huge = Uint8Array.from(shot);
    new DataView(huge.buffer).setUint32(16, 10_000);
    new DataView(huge.buffer).setUint32(20, 10_000);
    expect(prepareImage(huge, LIMITS)).toBeUndefined();
  });
});

describe("what read does with a file's bytes", () => {
  it("is nothing for a file that is not a picture, whatever it is named", () => {
    expect(
      preparePicture(new TextEncoder().encode("just text"), LIMITS),
    ).toBeNull();
  });

  it("describes a picture without preparing it for a model that cannot see", () => {
    expect(preparePicture(screenshot(64, 32), null)).toEqual({
      mimeType: "image/png",
      width: 64,
      height: 32,
      shown: null,
      refusal: null,
    });
  });

  it("refuses in plain words a picture with too many pixels to decode", () => {
    const huge = Uint8Array.from(screenshot(200, 100));
    new DataView(huge.buffer).setUint32(16, 10_000);
    new DataView(huge.buffer).setUint32(20, 10_000);
    const prepared = preparePicture(huge, LIMITS);
    expect(prepared).toMatchObject({
      mimeType: "image/png",
      width: 10_000,
      height: 10_000,
      shown: null,
    });
    expect(prepared?.refusal).toMatch(/10000x10000 pixels, more than the 25/u);
  });

  it("refuses a damaged picture in plain words", () => {
    const prepared = preparePicture(
      screenshot(200, 100).subarray(0, 100),
      LIMITS,
    );
    expect(prepared?.shown).toBeNull();
    expect(prepared?.refusal).toMatch(/could not be decoded/u);
  });

  it("sends a GIF or WebP as it is, and refuses one over the limits", () => {
    const small = gif(300, 200, 100);
    expect(preparePicture(small, LIMITS)?.shown?.bytes).toBe(small);
    expect(preparePicture(gif(300, 200, 700_000), LIMITS)?.refusal).toMatch(
      /over the 0\.7 MB a picture may be, and a GIF is not made smaller/u,
    );
    expect(preparePicture(webp(9000, 100), LIMITS)?.refusal).toMatch(
      /9000x100 pixels, over the 8000/u,
    );
    expect(preparePicture(webp(1600, 1200), LIMITS)).toMatchObject({
      mimeType: "image/webp",
      width: 1600,
      height: 1200,
      shown: { mimeType: "image/webp", width: 1600, height: 1200 },
    });
  });
});

describe("scaling and turning pixels", () => {
  it("averages the pixels each new one covers", () => {
    const data = Uint8Array.from([
      0, 0, 0, 255, 255, 255, 255, 255, 100, 100, 100, 255, 200, 200, 200, 255,
    ]);
    expect([...downscale(data, 2, 2, 1, 1, false)]).toEqual([
      139, 139, 139, 255,
    ]);
    expect([...downscale(data, 4, 1, 2, 1, false)]).toEqual([
      128, 128, 128, 255, 150, 150, 150, 255,
    ]);
    const three = Uint8Array.from([
      0, 0, 0, 255, 90, 90, 90, 255, 180, 180, 180, 255,
    ]);
    expect([...downscale(three, 3, 1, 2, 1, false)]).toEqual([
      30, 30, 30, 255, 150, 150, 150, 255,
    ]);
  });

  it("turns pixels for each of the eight orientations", () => {
    const a = [1, 1, 1, 1];
    const b = [2, 2, 2, 2];
    const data = Uint8Array.from([...a, ...b]);
    expect([...orient(data, 2, 1, 2)]).toEqual([...b, ...a]);
    expect([...orient(data, 2, 1, 3)]).toEqual([...b, ...a]);
    expect([...orient(data, 2, 1, 4)]).toEqual([...a, ...b]);
    expect([...orient(data, 2, 1, 5)]).toEqual([...a, ...b]);
    expect([...orient(data, 2, 1, 6)]).toEqual([...a, ...b]);
    expect([...orient(data, 2, 1, 7)]).toEqual([...b, ...a]);
    expect([...orient(data, 2, 1, 8)]).toEqual([...b, ...a]);
  });
});
