// The sizes of pictures a chat has shown, kept across reloads. A reply names a picture by its
// path and nothing says how big it is until its bytes arrive, so a chat that loads would lay each
// one out as a guess and move everything below it when the picture came. What was seen once is
// laid out at its real size from the first paint.
import { frameStorage } from "@bb-box/agents-client/frameStorage";

export type ImageSize = { readonly width: number; readonly height: number };

const STORAGE_KEY = "agents:image-sizes:v1";
const MAX_ENTRIES = 500;

let sizes: Map<string, ImageSize> | null = null;

/** Paths are long and there are many: a short hash of the key is what is kept. */
function hashOf(key: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < key.length; index += 1) {
    const code = key.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

function isSize(width: unknown, height: unknown): boolean {
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  );
}

function load(): Map<string, ImageSize> {
  if (sizes) return sizes;
  sizes = new Map();
  try {
    const stored: unknown = JSON.parse(
      frameStorage.getItem(STORAGE_KEY) ?? "[]",
    );
    if (Array.isArray(stored)) {
      for (const entry of stored) {
        if (!Array.isArray(entry)) continue;
        const [hash, width, height] = entry as unknown[];
        if (typeof hash === "string" && isSize(width, height)) {
          sizes.set(hash, { width: width as number, height: height as number });
        }
      }
    }
  } catch {
    // No storage, or something else's idea of this key: start empty.
  }
  return sizes;
}

/** The size this picture had when it was last shown, if it was. */
export function recallImageSize(key: string): ImageSize | undefined {
  return load().get(hashOf(key));
}

/** Keeps the size a picture turned out to have; the least recently kept are dropped first. */
export function rememberImageSize(key: string, size: ImageSize): void {
  if (!isSize(size.width, size.height)) return;
  const all = load();
  const hash = hashOf(key);
  const known = all.get(hash);
  if (known && known.width === size.width && known.height === size.height)
    return;
  all.delete(hash);
  all.set(hash, { width: size.width, height: size.height });
  while (all.size > MAX_ENTRIES) {
    const oldest = all.keys().next();
    if (oldest.done) break;
    all.delete(oldest.value);
  }
  try {
    frameStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        Array.from(all, ([entry, { width, height }]) => [entry, width, height]),
      ),
    );
  } catch {
    // Kept for this page only.
  }
}

/** For tests: forget what this page has read from storage. */
export function resetImageSizeMemoryForTest(): void {
  sizes = null;
}
