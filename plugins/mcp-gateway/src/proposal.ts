import { createHash } from "node:crypto";

const CREDENTIAL_NAME_PARTS = [
  "token",
  "key",
  "secret",
  "password",
  "passwd",
  "pwd",
  "auth",
  "sig",
  "credential",
  "session",
  "jwt",
  "bearer",
];
const CREDENTIAL_PREFIXES =
  /^(?:sk[-_]|rk[-_]|pk_live|ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|xox[abprs]-|AKIA|eyJ)/u;
const RANDOM_LOOKING = /^[A-Za-z0-9_\-.~+/=]{32,}$/u;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

export function digestOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function looksLikeCredentialValue(value: string): boolean {
  if (CREDENTIAL_PREFIXES.test(value)) return true;
  return (
    RANDOM_LOOKING.test(value) &&
    /[a-z]/u.test(value) &&
    /[A-Z]/u.test(value) &&
    /[0-9]/u.test(value)
  );
}

export function looksLikeCredentialName(name: string): boolean {
  const lower = name.toLowerCase();
  return CREDENTIAL_NAME_PARTS.some((part) => lower.includes(part));
}

function preview(value: string): string {
  return value.length <= 6 ? "…" : `${value.slice(0, 4)}…`;
}

export interface CredentialFinding {
  where: "query" | "path" | "fragment";
  label: string;
  value: string;
}

export function findCredentials(address: string): CredentialFinding[] {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return [];
  }
  const found: CredentialFinding[] = [];
  for (const [name, value] of url.searchParams) {
    if (
      value !== "" &&
      (looksLikeCredentialName(name) || looksLikeCredentialValue(value))
    ) {
      found.push({ where: "query", label: `${name}=${preview(value)}`, value });
    }
  }
  for (const segment of url.pathname.split("/")) {
    const decoded = safeDecode(segment);
    if (decoded !== "" && looksLikeCredentialValue(decoded)) {
      found.push({ where: "path", label: preview(decoded), value: segment });
    }
  }
  const fragment = url.hash.replace(/^#/u, "");
  if (fragment !== "") {
    for (const part of fragment.split("&")) {
      const [name = "", value = ""] = part.split("=");
      if (
        value !== "" &&
        (looksLikeCredentialName(name) || looksLikeCredentialValue(value))
      ) {
        found.push({
          where: "fragment",
          label: `${name}=${preview(value)}`,
          value,
        });
      }
    }
  }
  return found;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function credentialWarnings(address: string): string[] {
  return findCredentials(address).map((finding) =>
    finding.where === "path"
      ? `The address has "${finding.label}" in its path, which looks like a credential. It would be stored and shown as part of the address; a key belongs in a header that you enter.`
      : `The address has "${finding.label}" in it, which looks like a credential. It would be stored and shown as part of the address; a key belongs in a header that you enter.`,
  );
}

export function maskAddress(address: string): string {
  let masked = address;
  for (const finding of findCredentials(address)) {
    masked = masked.split(finding.value).join("…");
  }
  return masked;
}
