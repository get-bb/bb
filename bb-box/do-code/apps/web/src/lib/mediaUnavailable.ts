/**
 * do-code: what a picture or video that could not be shown says in its place: "Image
 * unavailable: tracker (the reason)". No "·" between its parts.
 */
export function mediaUnavailableText(
  kind: "image" | "video",
  alt?: string | undefined,
  detail?: string | undefined,
): string {
  const label = kind === "video" ? "Video unavailable" : "Image unavailable";
  return `${label}${alt ? `: ${alt}` : ""}${detail ? ` (${detail})` : ""}`;
}
