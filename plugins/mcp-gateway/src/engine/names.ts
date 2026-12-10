import { createHash } from "node:crypto";

export const NAME_SEPARATOR = "__";

export const EXPOSED_NAME_MAX_LENGTH = 64;

const SAFE_NAME = /^[A-Za-z0-9_-]+$/u;

const SCHEME_SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const APP_SCHEME = "ui://";
const SKILL_SCHEME = "skill://";
const URI_SEPARATOR = "+";
const ID_SEPARATOR = ".";

export function exposedName(slug: string, name: string): string {
  const plain = `${slug}${NAME_SEPARATOR}${name}`;
  if (plain.length <= EXPOSED_NAME_MAX_LENGTH && SAFE_NAME.test(name)) {
    return plain;
  }
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 6);
  const cleaned = name.replace(/[^A-Za-z0-9_-]+/gu, "_");
  const room =
    EXPOSED_NAME_MAX_LENGTH -
    slug.length -
    NAME_SEPARATOR.length -
    hash.length -
    1;
  return `${slug}${NAME_SEPARATOR}${cleaned.slice(0, Math.max(room, 1))}_${hash}`;
}

export function slugOfExposedName(name: string): string | null {
  const at = name.indexOf(NAME_SEPARATOR);
  return at <= 0 ? null : name.slice(0, at);
}

function schemeSlug(slug: string): string {
  return slug.replaceAll("_", "-");
}

function slugOfScheme(scheme: string): string | null {
  return SCHEME_SLUG.test(scheme) ? scheme.replaceAll("-", "_") : null;
}

function hasScheme(uri: string, scheme: string): boolean {
  return uri.slice(0, scheme.length).toLowerCase() === scheme;
}

function isAppUri(uri: string): boolean {
  return hasScheme(uri, APP_SCHEME);
}

export function exposedUri(slug: string, uri: string): string {
  if (isAppUri(uri)) {
    const scheme = uri.slice(0, APP_SCHEME.length);
    return `${scheme}${schemeSlug(slug)}.${uri.slice(APP_SCHEME.length)}`;
  }
  if (hasScheme(uri, SKILL_SCHEME)) {
    const scheme = uri.slice(0, SKILL_SCHEME.length);
    return `${scheme}${schemeSlug(slug)}/${uri.slice(SKILL_SCHEME.length)}`;
  }
  return `${schemeSlug(slug)}${URI_SEPARATOR}${uri}`;
}

export function parseExposedUri(
  exposed: string,
): { slug: string; uri: string } | null {
  if (isAppUri(exposed)) {
    const rest = exposed.slice(APP_SCHEME.length);
    const at = rest.indexOf(".");
    const slug = at <= 0 ? null : slugOfScheme(rest.slice(0, at));
    return slug === null
      ? null
      : {
          slug,
          uri: `${exposed.slice(0, APP_SCHEME.length)}${rest.slice(at + 1)}`,
        };
  }
  if (hasScheme(exposed, SKILL_SCHEME)) {
    const scheme = exposed.slice(0, SKILL_SCHEME.length);
    const rest = exposed.slice(SKILL_SCHEME.length);
    const at = rest.indexOf("/");
    const slug = at <= 0 ? null : slugOfScheme(rest.slice(0, at));
    return slug === null
      ? null
      : { slug, uri: `${scheme}${rest.slice(at + 1)}` };
  }
  const at = exposed.indexOf(URI_SEPARATOR);
  const slug = at <= 0 ? null : slugOfScheme(exposed.slice(0, at));
  return slug === null ? null : { slug, uri: exposed.slice(at + 1) };
}

export function exposedId(slug: string, id: string): string {
  return `${slug}${ID_SEPARATOR}${id}`;
}

export function parseExposedId(
  exposed: string,
): { slug: string; id: string } | null {
  const at = exposed.indexOf(ID_SEPARATOR);
  return at <= 0
    ? null
    : { slug: exposed.slice(0, at), id: exposed.slice(at + 1) };
}

export interface ConnectionNames {
  readonly slug: string;
  name(upstream: string): string;
  uri(upstream: string): string;
  id(upstream: string): string;
}

export function namesOf(slug: string): ConnectionNames {
  return {
    slug,
    name: (upstream) => exposedName(slug, upstream),
    uri: (upstream) => exposedUri(slug, upstream),
    id: (upstream) => exposedId(slug, upstream),
  };
}
