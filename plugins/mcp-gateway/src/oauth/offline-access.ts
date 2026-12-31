const GOOGLE_HOST = "accounts.google.com";

export function requestOfflineAccess(url: URL, issuer: string): void {
  if (new URL(issuer).hostname !== GOOGLE_HOST) return;
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
}
