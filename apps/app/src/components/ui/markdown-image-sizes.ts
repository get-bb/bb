import { useState, type SyntheticEvent } from "react";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";

export interface MarkdownImageSize {
  width: number;
  height: number;
}

const REMEMBERED_IMAGE_LIMIT = 500;

const cache = createLastKnownCache({
  prefix: "bb.markdown-image-sizes",
  version: "1",
  schema: z.array(
    z.tuple([
      z.string(),
      z.number().int().positive(),
      z.number().int().positive(),
    ]),
  ),
});
const cacheKey = cache.key();

let remembered: Map<string, MarkdownImageSize> | null = null;

function rememberedSizes(): Map<string, MarkdownImageSize> {
  remembered ??= new Map(
    (cache.read(cacheKey) ?? []).map(([src, width, height]) => [
      src,
      { width, height },
    ]),
  );
  return remembered;
}

function persist(sizes: Map<string, MarkdownImageSize>): void {
  cache.write(
    cacheKey,
    [...sizes].map(([src, { width, height }]) => [src, width, height]),
  );
}

export function isRememberableImageSrc(src: string): boolean {
  return src !== "" && !src.startsWith("data:") && !src.startsWith("blob:");
}

export function recallMarkdownImageSize(src: string): MarkdownImageSize | null {
  if (!isRememberableImageSrc(src)) return null;
  return rememberedSizes().get(src) ?? null;
}

export function rememberMarkdownImageSize(
  src: string,
  size: MarkdownImageSize,
): void {
  if (!isRememberableImageSrc(src)) return;
  const sizes = rememberedSizes();
  const known = sizes.get(src);
  if (known?.width === size.width && known.height === size.height) return;
  sizes.delete(src);
  sizes.set(src, size);
  for (const oldest of sizes.keys()) {
    if (sizes.size <= REMEMBERED_IMAGE_LIMIT) break;
    sizes.delete(oldest);
  }
  persist(sizes);
}

export function forgetMarkdownImageSize(src: string): void {
  const sizes = rememberedSizes();
  if (sizes.delete(src)) persist(sizes);
}

export interface RememberedImageSize {
  size: MarkdownImageSize | null;
  awaitingSize: boolean;
  onLoad: (event: SyntheticEvent<HTMLImageElement>) => void;
  onError: () => void;
}

export function useRememberedImageSize(src: string): RememberedImageSize {
  const [learned, setLearned] = useState<{
    src: string;
    size: MarkdownImageSize | null;
  } | null>(null);
  const learnedHere = learned?.src === src ? learned : null;
  const size =
    learnedHere === null ? recallMarkdownImageSize(src) : learnedHere.size;
  const awaitingSize = size === null && learnedHere === null;
  return {
    size,
    awaitingSize,
    onLoad: (event) => {
      const { naturalWidth, naturalHeight } = event.currentTarget;
      if (naturalWidth === 0 || naturalHeight === 0) {
        if (awaitingSize) setLearned({ src, size: null });
        return;
      }
      rememberMarkdownImageSize(src, {
        width: naturalWidth,
        height: naturalHeight,
      });
      if (size?.width !== naturalWidth || size.height !== naturalHeight) {
        setLearned({
          src,
          size: { width: naturalWidth, height: naturalHeight },
        });
      }
    },
    onError: () => {
      forgetMarkdownImageSize(src);
      if (learnedHere === null || learnedHere.size !== null) {
        setLearned({ src, size: null });
      }
    },
  };
}

export function resetMarkdownImageSizesForTest(): void {
  remembered = null;
}
