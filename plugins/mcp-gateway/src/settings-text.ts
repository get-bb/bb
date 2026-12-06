function parse(address: string): URL | null {
  try {
    return new URL(address.trim());
  } catch {
    return null;
  }
}

export function addressLabel(address: string): string {
  const url = parse(address);
  if (url === null) return address;
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.host}${path}`;
}

const GENERIC_LABELS = new Set(["mcp", "api", "www", "app", "server"]);

export function nameFromAddress(address: string): string {
  const url = parse(address);
  if (url === null) return "";
  const { hostname } = url;
  if (
    hostname === "localhost" ||
    /^[\d.]+$/u.test(hostname) ||
    hostname.includes(":")
  ) {
    return url.port === "" ? hostname : `${hostname}:${url.port}`;
  }
  const labels = hostname.split(".");
  const meaningful = labels
    .slice(0, -1)
    .filter((label) => !GENERIC_LABELS.has(label));
  const picked = meaningful.at(-1) ?? labels[0] ?? hostname;
  return picked.charAt(0).toUpperCase() + picked.slice(1);
}
