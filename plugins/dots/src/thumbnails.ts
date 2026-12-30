import { portraitSize, version } from "./orbit";

export function completeFrame(
  pixels: unknown,
): pixels is Uint8ClampedArray<ArrayBuffer> {
  if (
    !(pixels instanceof Uint8ClampedArray) ||
    pixels.length !== portraitSize * portraitSize * 4
  )
    return false;
  let coverage = 0;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] >= 128 && ++coverage >= (portraitSize * portraitSize) / 100)
      return true;
  }
  return false;
}

const cacheName = "bb--dots-stills";
const limit = 24;
const memory = new Map<string, ImageData>();
let writes = Promise.resolve();
let generation = 0;

async function key(portrait: string) {
  const bytes = new TextEncoder().encode(portrait);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return new URL(
    "/bb--dots-stills/" + version + "/" + portraitSize + "/" + id,
    window.location.origin,
  ).href;
}
function remember(portrait: string, image: ImageData) {
  memory.delete(portrait);
  memory.set(portrait, image);
  if (memory.size > limit) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
}
export function recentStill(portrait: string) {
  const image = memory.get(portrait);
  if (image) remember(portrait, image);
  return image;
}
export async function loadStill(portrait: string) {
  const epoch = generation;
  try {
    if (!window.caches) return;
    const cache = await window.caches.open(cacheName);
    const response = await cache.match(await key(portrait));
    if (!response) return;
    const pixels = new Uint8ClampedArray(await response.arrayBuffer());
    if (epoch !== generation || !completeFrame(pixels)) return;
    const image = new ImageData(pixels, portraitSize, portraitSize);
    remember(portrait, image);
    return image;
  } catch {
    return;
  }
}
export function saveStill(portrait: string, image: ImageData) {
  remember(portrait, image);
  writes = writes
    .then(async () => {
      if (!window.caches) return;
      const cache = await window.caches.open(cacheName);
      const id = await key(portrait);
      await cache.put(id, new Response(image.data));
      const entries = await cache.keys();
      for (const entry of entries.slice(0, Math.max(0, entries.length - limit)))
        await cache.delete(entry);
    })
    .catch(() => {});
  return writes;
}
export function clearStills() {
  generation++;
  memory.clear();
  writes = writes
    .then(async () => {
      await window.caches?.delete(cacheName);
    })
    .catch(() => {});
  return writes;
}
