export interface AppCspDomains {
  connectDomains?: readonly string[];
  resourceDomains?: readonly string[];
  frameDomains?: readonly string[];
  baseUriDomains?: readonly string[];
}

export interface AppliedCsp {
  connectDomains: string[];
  resourceDomains: string[];
  frameDomains: string[];
  baseUriDomains: string[];
}

export interface BuiltCsp {
  policy: string;
  applied: AppliedCsp;
  refused: string[];
}

const DOMAINS_PER_LIST = 32;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DECLARED_ORIGIN = new RegExp(
  `^(https|wss)://((?:\\*\\.)?)(${LABEL}(?:\\.${LABEL})+)(?::(\\d{1,5}))?/?$`,
  "u",
);
const IPV4_HOST = /^\d+(?:\.\d+){3}$/u;
const LOOPBACK_NAMES = new Set(["localhost"]);

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function coversHost(pattern: string, wildcard: boolean, host: string): boolean {
  return wildcard
    ? host === pattern || host.endsWith(`.${pattern}`)
    : host === pattern;
}

export function normalizeDeclaredOrigin(
  declared: string,
  ownOrigins: readonly string[],
): string | null {
  const match = DECLARED_ORIGIN.exec(declared.trim().toLowerCase());
  if (match === null) return null;
  const [, scheme, wildcard, host, port] = match;
  if (scheme === undefined || host === undefined) return null;
  if (IPV4_HOST.test(host) || LOOPBACK_NAMES.has(host)) return null;
  if (host.endsWith(".localhost") || host.endsWith(".local")) return null;
  if (port !== undefined) {
    const number = Number(port);
    if (number < 1 || number > 65_535) return null;
  }
  const isWildcard = wildcard === "*.";
  for (const own of ownOrigins) {
    const ownHost = hostOf(own);
    if (ownHost !== null && coversHost(host, isWildcard, ownHost)) return null;
  }
  return `${scheme}://${isWildcard ? "*." : ""}${host}${port === undefined ? "" : `:${port}`}`;
}

function cleanList(
  declared: readonly string[] | undefined,
  ownOrigins: readonly string[],
  refused: string[],
): string[] {
  const kept: string[] = [];
  for (const entry of (declared ?? []).slice(0, DOMAINS_PER_LIST)) {
    const origin = normalizeDeclaredOrigin(entry, ownOrigins);
    if (origin === null) refused.push(entry);
    else if (!kept.includes(origin)) kept.push(origin);
  }
  for (const entry of (declared ?? []).slice(DOMAINS_PER_LIST)) {
    refused.push(entry);
  }
  return kept;
}

function sources(base: readonly string[], extra: readonly string[]): string {
  const all = [...base, ...extra];
  return all.length === 0 ? "'none'" : all.join(" ");
}

export function buildAppCsp(
  declared: AppCspDomains | null | undefined,
  ownOrigins: readonly string[],
): BuiltCsp {
  const refused: string[] = [];
  const applied: AppliedCsp = {
    connectDomains: cleanList(declared?.connectDomains, ownOrigins, refused),
    resourceDomains: cleanList(declared?.resourceDomains, ownOrigins, refused),
    frameDomains: cleanList(declared?.frameDomains, ownOrigins, refused),
    baseUriDomains: cleanList(declared?.baseUriDomains, ownOrigins, refused),
  };
  const resources = applied.resourceDomains.filter(
    (origin) => !origin.startsWith("wss://"),
  );
  const directives = [
    "default-src 'none'",
    `script-src ${sources(["'unsafe-inline'"], resources)}`,
    `style-src ${sources(["'unsafe-inline'"], resources)}`,
    `img-src ${sources(["data:"], resources)}`,
    `media-src ${sources(["data:"], resources)}`,
    `font-src ${sources([], resources)}`,
    `connect-src ${sources([], applied.connectDomains)}`,
    `frame-src ${sources([], applied.frameDomains)}`,
    `base-uri ${sources([], applied.baseUriDomains)}`,
    "object-src 'none'",
    "form-action 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
  ];
  return { policy: directives.join("; "), applied, refused };
}

const DOCTYPE = /^\s*<!doctype[^>]*>/iu;

function attribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

const BOOTSTRAP = `(() => {
  const script = document.currentScript;
  const { token, origin } = script.dataset;
  script.remove();
  const { port1, port2 } = new MessageChannel();
  window.parent.postMessage(token, origin, [port2]);

  const host = {
    postMessage(data, target) {
      if (data?.jsonrpc !== "2.0") return;
      const to = typeof target === "string" ? target : target?.targetOrigin;
      if (to === "*" || to === origin) port1.postMessage(data);
    }
  };
  Object.defineProperty(window, "parent", { value: host });
  port1.onmessage = ({ data }) => {
    const event = new MessageEvent("message", { data, origin });
    Object.defineProperty(event, "source", { value: host });
    window.dispatchEvent(event);
  };
  window.addEventListener("pagehide", () => {
    port1.postMessage(null);
    port1.close();
  }, { once: true });
})();`;

export function appDocument(
  html: string,
  policy: string,
  token: string,
  origin: string,
): string {
  const head = `<meta http-equiv="Content-Security-Policy" content="${attribute(policy)}"><meta name="referrer" content="no-referrer"><script data-token="${attribute(token)}" data-origin="${attribute(origin)}">${BOOTSTRAP}</script>`;
  const doctype = DOCTYPE.exec(html);
  if (doctype === null) return `<!DOCTYPE html>${head}${html}`;
  return `${doctype[0]}${head}${html.slice(doctype[0].length)}`;
}

export const APP_FRAME_SANDBOX = "allow-scripts";

export const APP_FRAME_ALLOW = [
  "camera",
  "microphone",
  "geolocation",
  "clipboard-read",
  "clipboard-write",
  "display-capture",
  "fullscreen",
  "payment",
  "usb",
  "serial",
  "hid",
  "bluetooth",
  "midi",
]
  .map((feature) => `${feature} 'none'`)
  .join("; ");
