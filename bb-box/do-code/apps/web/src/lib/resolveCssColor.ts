/**
 * A colour as the page paints it. The palette's custom properties hold Astryx tokens, which are
 * `light-dark()` pairs and `color-mix()`es of them: reading one with getPropertyValue gives that
 * text, which a canvas, a meta tag or a terminal cannot use. Painting it as the `color` of a probe
 * inside `context` resolves it against that element's color-scheme.
 */
export function resolveCssColor(
  value: string,
  context?: Element,
): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  // A plain colour (hex, rgb(), a name) is already what the page paints.
  if (!/\b(?:light-dark|color-mix|var)\(/.test(trimmed)) return trimmed;
  if (typeof document === "undefined") return null;
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = trimmed;
  if (probe.style.color === "") return null;
  (context ?? document.body).appendChild(probe);
  try {
    return getComputedStyle(probe).color || null;
  } finally {
    probe.remove();
  }
}
