import { sourceTarget, type SourceKind, type ThreadSource } from "../contract";

export { sourceTarget };

const KIND_LABELS: Record<SourceKind, string> = {
  message: "Mentioned in a message",
  agent: "Cited by the agent",
  fetched: "Fetched by the agent",
  search: "In web search results",
  tool: "Opened by a tool",
  read: "Read by the agent",
  edited: "Edited by the agent",
  added: "Added by hand",
  saved: "Saved by the agent",
};

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_SUFFIXES = [
  ".local",
  ".localhost",
  ".internal",
  ".lan",
  ".home.arpa",
  ".test",
  ".example",
  ".invalid",
  ".ts.net",
  ".getbb.app",
];

const FAVICON_SERVICE = "https://www.google.com/s2/favicons";

function pathSegments(source: ThreadSource & { type: "file" }): string[] {
  return source.path.split(/[\\/]/).filter(Boolean);
}

export function sourceLabel(source: ThreadSource): string {
  if (source.title !== null) return source.title;
  if (source.type === "file") {
    return pathSegments(source).at(-1) ?? source.path;
  }
  let url: URL;
  try {
    url = new URL(source.url);
  } catch {
    return source.url;
  }
  const host = url.host.replace(/^www\./, "");
  const path = (url.pathname + url.search).replace(/\/$/, "");
  return host + path;
}

export function sourceDetail(source: ThreadSource): string | null {
  if (source.type === "link") {
    return source.title === null ? null : source.host.replace(/^www\./, "");
  }
  const directories = pathSegments(source).slice(0, -1);
  return directories.length === 0 ? null : directories.slice(-2).join("/");
}

export function sourceTooltip(source: ThreadSource): string {
  const where = source.kinds.map((kind) => KIND_LABELS[kind]).join(", ");
  const times = source.mentions === 1 ? "once" : source.mentions + " times";
  const missing =
    source.type === "file" && source.exists === false
      ? "\nNot found on its machine when last mentioned"
      : "";
  return sourceTarget(source) + "\n" + where + " (" + times + ")" + missing;
}

export type SourceIconName =
  | "Globe"
  | "Search"
  | "Link"
  | "FileText"
  | "Folder";

export function sourceIcon(source: ThreadSource): SourceIconName {
  if (source.type === "file") return source.folder ? "Folder" : "FileText";
  if (source.kinds.includes("fetched")) return "Globe";
  if (source.kinds.length === 1 && source.kinds[0] === "search")
    return "Search";
  return "Link";
}

export function isPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.length === 0 || !host.includes(".")) return false;
  if (host.includes(":") || host.startsWith("[") || IPV4.test(host)) {
    return false;
  }
  return !PRIVATE_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) || host === suffix.slice(1),
  );
}

export function siteIconUrl(source: ThreadSource): string | null {
  if (source.type !== "link") return null;
  let hostname: string;
  try {
    hostname = new URL(source.url).hostname;
  } catch {
    return null;
  }
  if (!isPublicHostname(hostname)) return null;
  return FAVICON_SERVICE + "?domain=" + encodeURIComponent(hostname) + "&sz=32";
}
