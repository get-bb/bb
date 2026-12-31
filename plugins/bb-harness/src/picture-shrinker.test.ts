import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import jpeg from "jpeg-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPictureShrinker, pictureWorkerUrl } from "./picture-shrinker.js";
import {
  IMAGE_MAX_EDGE,
  IMAGE_MAX_PIXELS,
  type ImageLimits,
} from "./pictures.js";

const PLUGIN_ROOT = resolve(import.meta.dirname, "..");
const LIMITS: ImageLimits = {
  maxEdge: IMAGE_MAX_EDGE,
  maxPixels: IMAGE_MAX_PIXELS,
  maxBytes: 3_538_944,
};

function noiseJpeg(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  let seed = 11;
  for (let index = 0; index < data.length; index++) {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    data[index] = index % 4 === 3 ? 255 : (seed >>> 16) & 255;
  }
  return new Uint8Array(jpeg.encode({ width, height, data }, 95).data);
}

describe("making a picture smaller in a worker thread", () => {
  let staged: string;

  beforeAll(async () => {
    staged = await mkdtemp(join(tmpdir(), "bb-harness-picture-worker-"));
    await mkdir(join(staged, "scripts"));
    await cp(join(PLUGIN_ROOT, "src"), join(staged, "src"), {
      recursive: true,
    });
    await cp(
      join(PLUGIN_ROOT, "scripts", "stage-assets.mjs"),
      join(staged, "scripts", "stage-assets.mjs"),
    );
    await cp(join(PLUGIN_ROOT, "package.json"), join(staged, "package.json"));
    await symlink(
      join(PLUGIN_ROOT, "node_modules"),
      join(staged, "node_modules"),
      "dir",
    );
    await import(
      pathToFileURL(join(staged, "scripts", "stage-assets.mjs")).href
    );
  }, 120_000);

  afterAll(async () => {
    await rm(staged, { recursive: true, force: true });
  });

  it("makes a 6 MP photo over the limit small enough while the server's own thread keeps running", async () => {
    const url = pictureWorkerUrl(join(staged, "dist"));
    expect(url).toBeDefined();
    const shrinker = createPictureShrinker(url);
    const photo = noiseJpeg(3000, 2000);
    expect(photo.length).toBeGreaterThan(LIMITS.maxBytes);

    const started = performance.now();
    let lastTick = started;
    let longestGap = 0;
    const tick = () => {
      const now = performance.now();
      longestGap = Math.max(longestGap, now - lastTick);
      lastTick = now;
    };
    const timer = setInterval(tick, 5);
    const shown = await shrinker.shrink(photo, LIMITS);
    clearInterval(timer);
    tick();
    const took = lastTick - started;
    await shrinker.close();

    expect(shown?.mimeType).toBe("image/jpeg");
    expect(shown?.from).toEqual({
      mimeType: "image/jpeg",
      width: 3000,
      height: 2000,
      bytes: photo.length,
    });
    expect(Math.max(shown?.width ?? 0, shown?.height ?? 0)).toBeLessThanOrEqual(
      IMAGE_MAX_EDGE,
    );
    expect((shown?.width ?? 0) * (shown?.height ?? 0)).toBeLessThanOrEqual(
      IMAGE_MAX_PIXELS,
    );
    expect(shown?.bytes.length).toBeLessThanOrEqual(LIMITS.maxBytes);
    expect(took).toBeGreaterThan(100);
    expect(longestGap).toBeLessThan(took / 2);
  }, 60_000);

  it("gives no copy for a damaged picture, and the next picture is still made smaller", async () => {
    const shrinker = createPictureShrinker(
      pictureWorkerUrl(join(staged, "dist")),
    );
    const damaged = noiseJpeg(3000, 2000);
    damaged.fill(0, 600);
    const [broken, next] = await Promise.all([
      shrinker.shrink(damaged, LIMITS),
      shrinker.shrink(noiseJpeg(2000, 1500), LIMITS),
    ]);
    await shrinker.close();
    expect(broken).toBeUndefined();
    expect(next?.mimeType).toBe("image/jpeg");
    expect(Math.max(next?.width ?? 0, next?.height ?? 0)).toBeLessThanOrEqual(
      IMAGE_MAX_EDGE,
    );
  }, 60_000);

  it("finds no worker where none was built, and then makes pictures smaller on the calling thread", async () => {
    expect(pictureWorkerUrl(join(staged, "src"))).toBeUndefined();
    const shown = await createPictureShrinker(undefined).shrink(
      noiseJpeg(2000, 1500),
      LIMITS,
    );
    expect(Math.max(shown?.width ?? 0, shown?.height ?? 0)).toBeLessThanOrEqual(
      IMAGE_MAX_EDGE,
    );
  }, 60_000);
});
