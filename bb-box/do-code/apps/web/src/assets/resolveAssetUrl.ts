/** A link the server gave (a path on its origin, usually), made absolute on `httpBaseUrl`. */
export function resolveAssetUrl(
  httpBaseUrl: string,
  relativeUrl: string,
): string | null {
  try {
    return new URL(relativeUrl, httpBaseUrl).toString();
  } catch {
    return null;
  }
}
