import type { CSSProperties } from "react";
import { pluginLayoutScope } from "@/lib/plugin-layout";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";

const geometry = z.object({
  card: z.number().positive().max(400),
  footer: z.number().positive().max(200),
  gap: z.number().min(-40).max(80),
  bottom: z.number().min(0).max(80),
  inset: z.number().min(0).max(64),
});
const cache = createLastKnownCache({
  prefix: "bb.new-thread-shell",
  version: "3",
  schema: geometry,
});

export function clearNewThreadShell() {
  cache.clear();
}

export function rememberNewThreadShell(
  box: HTMLDivElement | null,
  provider: string,
) {
  if (!box) return;
  const frame = requestAnimationFrame(() => {
    const footer = box.nextElementSibling;
    if (!footer?.parentElement || !footer.matches("[data-new-thread-footer]"))
      return;
    const card = box.getBoundingClientRect();
    const tray = footer.getBoundingClientRect();
    if (!card.height || !tray.height) return;
    const key = cache.key(provider, ...pluginLayoutScope());
    if (card.top <= tray.top) {
      cache.remove(key);
      return;
    }
    const result = geometry.safeParse({
      card: card.height,
      footer: tray.height,
      gap: card.top - tray.bottom,
      bottom:
        parseFloat(getComputedStyle(footer.parentElement).marginBottom) || 0,
      inset: parseFloat(getComputedStyle(footer).paddingLeft),
    });
    if (result.success) cache.write(key, result.data);
  });
  return () => cancelAnimationFrame(frame);
}

export function newThreadShellStyle(
  provider: string | null,
): (CSSProperties & Record<`--shell-${string}`, string>) | undefined {
  if (!provider || typeof window === "undefined" || !window.matchMedia) return;
  const layout = cache.read(cache.key(provider, ...pluginLayoutScope()));
  if (!layout) return;
  return {
    "--shell-card": layout.card + "px",
    "--shell-footer": layout.footer + "px",
    "--shell-gap": layout.gap + "px",
    "--shell-bottom": layout.bottom + "px",
    "--shell-inset": layout.inset + "px",
  };
}
