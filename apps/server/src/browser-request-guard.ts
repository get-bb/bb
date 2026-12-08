import { isIP } from "node:net";
import {
  buildLocalAppOrigins,
  type BuildLocalAppOriginsArgs,
} from "@bb/config/local-app-origins";
import { availableServerAccessOrigins } from "./services/plugins/plugin-server-access-registry.js";
import type { ServerRuntimeConfig } from "./types.js";

interface BrowserRequestGuardDeps {
  config: Pick<ServerRuntimeConfig, "serverPort" | "appUrl" | "devAppPort">;
}

export interface BrowserRequestProblem {
  status: 403 | 415;
  code: "forbidden_host" | "forbidden_origin" | "unsupported_media_type";
  error: string;
}

interface BrowserRequestGuardOptions {
  requireJsonForMutation?: boolean;
}

interface BrowserRequestContext {
  req: {
    url: string;
    method: string;
    header(name: string): string | undefined;
  };
}

export function allowedAppOrigins(deps: BrowserRequestGuardDeps): Set<string> {
  const args: BuildLocalAppOriginsArgs = {
    serverPort: deps.config.serverPort,
  };
  if (deps.config.appUrl !== undefined) {
    args.appUrl = deps.config.appUrl;
  }
  if (deps.config.devAppPort !== undefined) {
    args.devAppPort = deps.config.devAppPort;
  }
  return new Set([
    ...buildLocalAppOrigins(args).filter(
      (origin) => origin.startsWith("http://") || origin.startsWith("https://"),
    ),
    ...availableServerAccessOrigins(),
  ]);
}

function knownAppPorts(deps: BrowserRequestGuardDeps): Set<number> {
  const ports = new Set<number>([deps.config.serverPort]);
  if (deps.config.devAppPort !== undefined) {
    ports.add(deps.config.devAppPort);
  }
  return ports;
}

export function effectivePort(url: URL): number | null {
  if (url.port.length > 0) {
    const port = Number(url.port);
    return Number.isInteger(port) ? port : null;
  }
  if (url.protocol === "http:") {
    return 80;
  }
  if (url.protocol === "https:") {
    return 443;
  }
  return null;
}

function parseRequestHost(host: string, protocol: string): URL | null {
  if (!/^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]+)?$/iu.test(host)) {
    return null;
  }
  try {
    const url = new URL(`${protocol}//${host}`);
    return effectivePort(url) !== 0 &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.pathname === "/" &&
      url.search.length === 0 &&
      url.hash.length === 0
      ? url
      : null;
  } catch {
    return null;
  }
}

function isTrustedHostname(
  hostname: string,
  deps: BrowserRequestGuardDeps,
): boolean {
  const address = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  return (
    hostname === "localhost" ||
    isIP(address) !== 0 ||
    [...allowedAppOrigins(deps)].some(
      (origin) => new URL(origin).hostname === hostname,
    )
  );
}

export function requestHostProblem(
  context: BrowserRequestContext,
  deps: BrowserRequestGuardDeps,
): BrowserRequestProblem | null {
  const host = context.req.header("host") ?? new URL(context.req.url).host;
  const target = parseRequestHost(host, "http:");
  if (target !== null && isTrustedHostname(target.hostname, deps)) {
    return null;
  }
  return {
    status: 403,
    code: "forbidden_host",
    error:
      'Host must be localhost, an IP address, the address of a route turned on in Settings → Machines, or the hostname configured in BB_APP_URL. To allow your custom hostname, run "npx bb-app config set BB_APP_URL https://bb.example.com" on the machine running BB (including the desktop app), replacing https://bb.example.com with your app URL, then reload this page.',
  };
}

function requestTargets(context: BrowserRequestContext): URL[] {
  const requestUrl = new URL(context.req.url);
  const targets = [requestUrl];
  const forwardedProtocol =
    context.req.header("x-forwarded-proto")?.split(",", 1)[0]?.trim() ||
    requestUrl.protocol.replace(/:$/u, "");

  for (const rawHost of [
    context.req.header("host"),
    context.req.header("x-forwarded-host")?.split(",", 1)[0]?.trim(),
  ]) {
    if (rawHost === undefined || rawHost.length === 0) {
      continue;
    }
    const target = parseRequestHost(rawHost, `${forwardedProtocol}:`);
    if (target !== null) {
      targets.push(target);
    }
  }
  return targets;
}

function isTrustedOrigin(
  context: BrowserRequestContext,
  deps: BrowserRequestGuardDeps,
  origin: string,
): boolean {
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (
    originUrl.origin !== origin ||
    (originUrl.protocol !== "http:" && originUrl.protocol !== "https:")
  ) {
    return false;
  }

  if (allowedAppOrigins(deps).has(originUrl.origin)) {
    return true;
  }

  const targets = requestTargets(context).filter((target) =>
    isTrustedHostname(target.hostname, deps),
  );
  if (targets.some((target) => target.origin === originUrl.origin)) {
    return true;
  }

  const originPort = effectivePort(originUrl);
  if (originPort === null || !knownAppPorts(deps).has(originPort)) {
    return false;
  }

  return targets.some((target) => target.hostname === originUrl.hostname);
}

function isJsonContentType(contentType: string | undefined): boolean {
  return (
    contentType?.split(";", 1)[0]?.trim().toLowerCase() === "application/json"
  );
}

export function browserRequestProblem(
  context: BrowserRequestContext,
  deps: BrowserRequestGuardDeps,
  options: BrowserRequestGuardOptions = {},
): BrowserRequestProblem | null {
  const origin = context.req.header("origin");
  if (origin !== undefined && !isTrustedOrigin(context, deps, origin)) {
    return {
      status: 403,
      code: "forbidden_origin",
      error: `origin "${origin}" is not a local BB app origin`,
    };
  }

  const method = context.req.method.toUpperCase();
  const contentType = context.req.header("content-type");
  const bodylessDelete = method === "DELETE" && contentType === undefined;
  if (
    options.requireJsonForMutation === true &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !bodylessDelete &&
    !isJsonContentType(contentType)
  ) {
    return {
      status: 415,
      code: "unsupported_media_type",
      error: "content-type must be application/json",
    };
  }

  return null;
}
