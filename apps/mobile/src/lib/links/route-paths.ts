function routeWithNestedPath(
  pathname: string,
  params: URLSearchParams,
  key: "path" | "next",
  destination: string | undefined,
): string {
  if (destination !== undefined)
    params.set(key, destination.replaceAll("%", "%25"));
  const query = params.toString();
  return query ? pathname + "?" + query : pathname;
}

export function webViewShellPath({
  profileId,
  path,
}: {
  profileId?: string | null;
  path?: string;
}): string {
  const params = new URLSearchParams();
  if (profileId != null) params.set("profileId", profileId);
  return routeWithNestedPath("/webview", params, "path", path);
}

export function addServerPath({
  profileId,
  serverUrl,
  next,
}: {
  profileId?: string;
  serverUrl?: string;
  next?: string;
}): string {
  const params = new URLSearchParams();
  if (profileId !== undefined) params.set("profileId", profileId);
  if (serverUrl !== undefined) params.set("serverUrl", serverUrl);
  return routeWithNestedPath(
    "/settings/servers/add",
    params,
    "next",
    next === "/" ? undefined : next,
  );
}
