const GOOGLE_ISSUER_HOST = "accounts.google.com";

export function requestOfflineAccess(url: URL, issuer: string): void {
  let host: string;
  try {
    host = new URL(issuer).hostname;
  } catch {
    return;
  }
  if (host !== GOOGLE_ISSUER_HOST) return;
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
}
