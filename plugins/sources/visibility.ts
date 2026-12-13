import type { SourceKind } from "./contract.js";

export interface VisibilitySettings {
  autoAddDomains: readonly string[];
  autoAddFileExtensions: readonly string[];
  autoAddWebLinks: boolean;
  autoAddFileLinks: boolean;
}

export interface VisibilityCandidate {
  type: "link" | "file";
  target: string;
  kinds: readonly SourceKind[];
  pinned: boolean;
  folder: boolean;
  exists: boolean | null;
}

const LINKED_KINDS: readonly SourceKind[] = ["message", "agent"];

export function parseDomainList(text: string): string[] {
  const domains = new Set<string>();
  for (const entry of text.split(/[\s,]+/)) {
    let domain = entry.trim().toLowerCase();
    if (domain.length === 0) continue;
    domain = domain.replace(/^[a-z][\w+.-]*:\/\//, "");
    domain = domain.replace(/[/?#].*$/, "");
    domain = domain.replace(/:\d+$/, "");
    domain = domain.replace(/^\*?\.+/, "");
    if (domain.length > 0) domains.add(domain);
  }
  return [...domains];
}

export function parseFileExtensions(text: string): string[] {
  const extensions = new Set<string>();
  for (const entry of text.split(/[\s,]+/)) {
    const extension = entry
      .trim()
      .toLowerCase()
      .replace(/^\*?\.+/, "");
    if (/^[a-z0-9]{1,10}$/.test(extension)) extensions.add(extension);
  }
  return [...extensions];
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function extensionOf(path: string): string | null {
  const name = path.split("/").at(-1) ?? path;
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? null : name.slice(dot + 1).toLowerCase();
}

export function isAllowedHost(
  host: string,
  domains: readonly string[],
): boolean {
  if (domains.length === 0) return true;
  return domains.some(
    (domain) => host === domain || host.endsWith("." + domain),
  );
}

export function isAllowedExtension(
  path: string,
  extensions: readonly string[],
): boolean {
  if (extensions.length === 0) return true;
  const extension = extensionOf(path);
  return extension !== null && extensions.includes(extension);
}

function linkedInConversation(source: VisibilityCandidate): boolean {
  return source.kinds.some((kind) => LINKED_KINDS.includes(kind));
}

function chosenOnPurpose(source: VisibilityCandidate): boolean {
  return (
    source.pinned ||
    source.kinds.includes("added") ||
    source.kinds.includes("saved")
  );
}

export function isVisible(
  source: VisibilityCandidate,
  settings: VisibilitySettings,
): boolean {
  if (chosenOnPurpose(source)) return true;
  if (source.type === "file") {
    return (
      settings.autoAddFileLinks &&
      source.exists !== false &&
      linkedInConversation(source) &&
      (source.folder ||
        isAllowedExtension(source.target, settings.autoAddFileExtensions))
    );
  }
  if (!settings.autoAddWebLinks || !linkedInConversation(source)) return false;
  const host = hostOf(source.target);
  return host !== null && isAllowedHost(host, settings.autoAddDomains);
}
