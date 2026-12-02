import path from "node:path";

export const MAX_INLINED_ASSET_BYTES = 16 * 1024 * 1024;
export const MAX_INLINED_ASSETS = 256;
export const ASSET_READ_AHEAD = 6;
const MAX_STYLESHEET_DEPTH = 4;

export interface LocalAsset {
  bytes: Buffer;
  mimeType: string | null;
}

export type ReadLocalAsset = (file: string) => Promise<LocalAsset | null>;

type AssetKind = "file" | "script" | "stylesheet";

const RAW_TEXT_ELEMENTS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "noembed",
  "noframes",
  "noscript",
  "iframe",
]);

const MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTRIBUTE =
  /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const CSS_REFERENCE =
  /\/\*[\s\S]*?(?:\*\/|$)|@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|"([^"]*)"|'([^']*)')|url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;

const SRC_ELEMENTS = new Set([
  "img",
  "video",
  "audio",
  "source",
  "track",
  "input",
  "embed",
]);

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:(amp|quot|apos|lt|gt)|#(\d+)|#x([0-9a-f]+));/gi,
    (match, named: string | undefined, decimal, hex) => {
      if (named !== undefined) {
        return (
          { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" }[
            named.toLowerCase()
          ] ?? match
        );
      }
      const codePoint = Number.parseInt(decimal ?? hex, decimal ? 10 : 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    },
  );
}

const attributeValue = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function localAssetPath(
  reference: string,
  fromFile: string,
): string | null {
  const trimmed = reference.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
  ) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmed.replace(/[?#][\s\S]*$/, ""));
  } catch {
    return null;
  }
  if (decoded.length === 0) return null;
  const resolved = path.posix.normalize(
    path.posix.join(path.posix.dirname(fromFile), decoded),
  );
  if (
    resolved === ".." ||
    resolved.startsWith("../") ||
    resolved.startsWith("/")
  ) {
    return null;
  }
  return resolved;
}

const SAFE_MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

function dataUrl(mimeType: string, bytes: Buffer): string {
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

class AssetInliner {
  private remainingBytes: number;
  private remainingAssets = MAX_INLINED_ASSETS;
  private readonly urls = new Map<string, string | null>();

  constructor(
    private readonly read: ReadLocalAsset,
    maxBytes: number,
  ) {
    this.remainingBytes = maxBytes;
  }

  async url(
    reference: string,
    fromFile: string,
    kind: AssetKind,
    depth: number,
  ): Promise<string | null> {
    const file = localAssetPath(reference, fromFile);
    if (file === null) return null;
    const key = `${kind}:${file}`;
    if (this.urls.has(key)) return this.urls.get(key) ?? null;
    const url = await this.load(file, kind, depth);
    this.urls.set(key, url);
    return url;
  }

  private async load(
    file: string,
    kind: AssetKind,
    depth: number,
  ): Promise<string | null> {
    if (this.remainingAssets <= 0) return null;
    this.remainingAssets -= 1;
    const asset = await this.read(file).catch(() => null);
    if (asset === null || asset.bytes.length > this.remainingBytes) {
      return null;
    }
    this.remainingBytes -= asset.bytes.length;
    if (kind === "stylesheet") {
      const css =
        depth < MAX_STYLESHEET_DEPTH
          ? await this.css(asset.bytes.toString("utf8"), file, depth + 1)
          : asset.bytes.toString("utf8");
      return dataUrl("text/css;charset=utf-8", Buffer.from(css, "utf8"));
    }
    if (kind === "script") return dataUrl("text/javascript", asset.bytes);
    const mimeType =
      asset.mimeType !== null && SAFE_MIME_TYPE.test(asset.mimeType)
        ? asset.mimeType
        : "application/octet-stream";
    return dataUrl(mimeType, asset.bytes);
  }

  async css(css: string, fromFile: string, depth: number): Promise<string> {
    let output = "";
    let at = 0;
    for (const match of css.matchAll(CSS_REFERENCE)) {
      const imported = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
      const referenced = match[6] ?? match[7] ?? match[8];
      let replacement: string | null = null;
      if (imported !== undefined) {
        const url = await this.url(imported, fromFile, "stylesheet", depth);
        if (url !== null) replacement = `@import url(${url})`;
      } else if (referenced !== undefined) {
        const url = await this.url(referenced, fromFile, "file", depth);
        if (url !== null) replacement = `url(${url})`;
      }
      if (replacement === null) continue;
      output += css.slice(at, match.index) + replacement;
      at = match.index + match[0].length;
    }
    return output + css.slice(at);
  }

  private async srcset(value: string, fromFile: string): Promise<string> {
    const candidates: string[] = [];
    let rest = value;
    for (;;) {
      rest = rest.replace(/^[\s,]+/, "");
      if (rest.length === 0) break;
      let reference = /^\S+/.exec(rest)?.[0] ?? "";
      rest = rest.slice(reference.length);
      let descriptor = "";
      if (reference.endsWith(",")) {
        reference = reference.replace(/,+$/, "");
      } else {
        const descriptorText = /^[^,]*/.exec(rest)?.[0] ?? "";
        descriptor = descriptorText.trim();
        rest = rest.slice(descriptorText.length);
      }
      const url = await this.url(reference, fromFile, "file", 0);
      const resolved = url ?? reference;
      candidates.push(
        descriptor.length > 0 ? `${resolved} ${descriptor}` : resolved,
      );
    }
    return candidates.join(", ");
  }

  private async attribute(
    element: string,
    name: string,
    value: string,
    attributes: ReadonlyMap<string, string>,
    fromFile: string,
  ): Promise<string | null> {
    if (name === "style") {
      const css = await this.css(value, fromFile, 0);
      return css === value ? null : css;
    }
    if (name === "src" && element === "script") {
      return this.url(value, fromFile, "script", 0);
    }
    if (name === "src" && SRC_ELEMENTS.has(element)) {
      return this.url(value, fromFile, "file", 0);
    }
    if (name === "poster" && element === "video") {
      return this.url(value, fromFile, "file", 0);
    }
    if (name === "srcset" && (element === "img" || element === "source")) {
      const srcset = await this.srcset(value, fromFile);
      return srcset === value ? null : srcset;
    }
    if ((name === "href" || name === "xlink:href") && element === "image") {
      return this.url(value, fromFile, "file", 0);
    }
    if (
      name === "href" &&
      element === "link" &&
      (attributes.get("rel") ?? "")
        .toLowerCase()
        .split(/\s+/)
        .includes("stylesheet")
    ) {
      return this.url(value, fromFile, "stylesheet", 0);
    }
    return null;
  }

  async tag(element: string, body: string, fromFile: string): Promise<string> {
    const matches = [...body.matchAll(ATTRIBUTE)];
    const attributes = new Map<string, string>();
    for (const match of matches) {
      const value = match[2] ?? match[3] ?? match[4];
      if (value !== undefined) {
        attributes.set(match[1]!.toLowerCase(), decodeHtmlEntities(value));
      }
    }
    let output = "";
    let at = 0;
    for (const match of matches) {
      const rawValue = match[2] ?? match[3] ?? match[4];
      if (rawValue === undefined) continue;
      const replacement = await this.attribute(
        element,
        match[1]!.toLowerCase(),
        decodeHtmlEntities(rawValue),
        attributes,
        fromFile,
      );
      if (replacement === null) continue;
      output +=
        body.slice(at, match.index) +
        `${match[1]}="${attributeValue(replacement)}"`;
      at = match.index + match[0].length;
    }
    return output + body.slice(at);
  }
}

function readingAhead(
  read: ReadLocalAsset,
  order: readonly string[],
): ReadLocalAsset {
  const started = new Map<string, Promise<LocalAsset | null>>();
  let cursor = 0;
  const start = (file: string) => {
    if (!started.has(file)) {
      started.set(
        file,
        read(file).catch(() => null),
      );
    }
  };
  return (file) => {
    const position = order.indexOf(file, cursor);
    if (position >= 0) {
      cursor = position + 1;
      for (const next of order.slice(cursor, cursor + ASSET_READ_AHEAD)) {
        start(next);
      }
    }
    const result = started.get(file) ?? read(file).catch(() => null);
    started.delete(file);
    return result;
  };
}

export async function inlineLocalAssets(
  html: string,
  options: { file: string; read: ReadLocalAsset; maxBytes?: number },
): Promise<string> {
  const maxBytes = options.maxBytes ?? MAX_INLINED_ASSET_BYTES;
  const order: string[] = [];
  await rewriteMarkup(
    html,
    options.file,
    new AssetInliner(async (file) => {
      order.push(file);
      return null;
    }, maxBytes),
  );
  return rewriteMarkup(
    html,
    options.file,
    new AssetInliner(readingAhead(options.read, order), maxBytes),
  );
}

async function rewriteMarkup(
  html: string,
  file: string,
  inliner: AssetInliner,
): Promise<string> {
  const markup = new RegExp(MARKUP.source, "g");
  let output = "";
  let at = 0;
  for (let match = markup.exec(html); match; match = markup.exec(html)) {
    const name = match[1];
    if (name === undefined) continue;
    const element = name.toLowerCase();
    const start = match.index;
    const end = start + match[0].length;
    output +=
      html.slice(at, start) +
      `<${name}${await inliner.tag(element, match[2] ?? "", file)}>`;
    at = end;
    if (element === "plaintext") break;
    if (!RAW_TEXT_ELEMENTS.has(element)) continue;
    const close = new RegExp(`</${element}\\s*>`, "i").exec(html.slice(end));
    const contentEnd = close ? end + close.index : html.length;
    const content = html.slice(end, contentEnd);
    output +=
      element === "style" ? await inliner.css(content, file, 0) : content;
    at = contentEnd;
    markup.lastIndex = contentEnd;
  }
  return output + html.slice(at);
}
