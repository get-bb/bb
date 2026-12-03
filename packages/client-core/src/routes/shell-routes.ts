export type ShellDocumentClass =
  | "thread"
  | "app"
  | "server"
  | "outside"
  | "external"
  | "refused";

const THREAD_DOCUMENT_PATH =
  /^\/(?:projects\/[A-Za-z0-9_-]+\/)?threads\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?$/u;

const SERVER_PATH_PREFIXES = ["/api", "/install", "/assets"];
const SERVER_PATHS = new Set(["/health", "/install.sh", "/install.ps1"]);

function tryDecode(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value.replace(/(?:%[0-9A-Fa-f]{2})+/gu, (match) => {
      try {
        return decodeURI(match);
      } catch {
        return match;
      }
    });
  }
}

export function canonicalRequestPath(href: string): string {
  const start = href.indexOf("/", href.indexOf(":") + 4);
  let index = start;
  for (; index < href.length; index += 1) {
    const code = href.charCodeAt(index);
    if (code === 37) {
      const query = href.indexOf("?", index);
      const hash = href.indexOf("#", index);
      const end =
        query === -1
          ? hash === -1
            ? undefined
            : hash
          : hash === -1
            ? query
            : Math.min(query, hash);
      const path = href.slice(start, end);
      return tryDecode(
        path.includes("%25") ? path.replace(/%25/gu, "%2525") : path,
      );
    }
    if (code === 63 || code === 35) break;
  }
  return href.slice(start, index);
}

function isServerPath(path: string): boolean {
  if (SERVER_PATHS.has(path)) return true;
  return SERVER_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

function isExternallyOpenable(url: URL): boolean {
  return (
    url.protocol === "http:" ||
    url.protocol === "https:" ||
    url.protocol === "mailto:"
  );
}

export function classifyShellDocument(
  href: string,
  serverUrl: string,
): ShellDocumentClass {
  let target: URL;
  let server: URL;
  try {
    target = new URL(href);
    server = new URL(serverUrl);
  } catch {
    return "refused";
  }
  if (target.origin !== server.origin) {
    return isExternallyOpenable(target) ? "external" : "refused";
  }
  if (target.username !== "" || target.password !== "") return "refused";
  const prefix = canonicalRequestPath(server.href).replace(/\/+$/u, "");
  const rawPrefix = server.pathname.replace(/\/+$/u, "");
  const canonical = canonicalRequestPath(target.href);
  if (isServerPath(canonical)) return "server";
  let path: string;
  if (prefix.length === 0) {
    path = canonical;
  } else if (canonical === prefix || canonical.startsWith(`${prefix}/`)) {
    path = canonical.slice(prefix.length) || "/";
  } else {
    return "outside";
  }
  if (isServerPath(path)) return "server";
  const rawPath = target.pathname.startsWith(`${rawPrefix}/`)
    ? target.pathname.slice(rawPrefix.length)
    : null;
  const exact = rawPath !== null && !rawPath.includes("%");
  return exact && THREAD_DOCUMENT_PATH.test(path) ? "thread" : "app";
}
