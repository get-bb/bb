export function getProjectFaviconCacheKey(workspaceRoot: string, url: string) {
  let revision = url;

  try {
    const pathname = new URL(url, "https://do-code.invalid").pathname;
    revision = pathname.slice(pathname.lastIndexOf("/") + 1);
  } catch {}

  return JSON.stringify([workspaceRoot, revision]);
}
