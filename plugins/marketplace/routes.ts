export function parseMarketplaceRoute(path: string) {
  if (!path) return { kind: "browse" } as const;
  const [kind, ...rest] = path.split("/");
  if ((kind === "entry" || kind === "author") && rest.length && rest[0]) {
    try {
      return {
        kind,
        id: rest.map((s) => decodeURIComponent(s)).join("/"),
      } as const;
    } catch {
      return { kind: "missing" } as const;
    }
  }
  return { kind: "missing" } as const;
}
