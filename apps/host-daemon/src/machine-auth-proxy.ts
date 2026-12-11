import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isLoopbackHostname } from "@bb/config/loopback";

const LOOPBACK_HOST = "127.0.0.1";

export interface MachineAuthProxyTarget {
  url: string;
  headers: Record<string, string>;
}

interface StartMachineAuthProxyOptions {
  target: () => MachineAuthProxyTarget;
  port?: number;
  allowPath?: (pathname: string) => boolean;
}

interface ResolvedProxyTarget {
  url: URL;
  headers: Record<string, string>;
}

function resolveProxyTarget(
  target: MachineAuthProxyTarget,
): ResolvedProxyTarget | null {
  const url = new URL(target.url);
  return url.protocol === "http:" || url.protocol === "https:"
    ? { url, headers: target.headers }
    : null;
}

export interface MachineAuthProxy {
  serverUrl: string;
  close(): Promise<void>;
}

const UPSTREAM_READY_TIMEOUT_MS = 10_000;
const UPSTREAM_READY_ATTEMPTS = 3;

class UpstreamNotReadyError extends Error {
  constructor() {
    super(
      `Upstream connection did not finish connecting within ${UPSTREAM_READY_TIMEOUT_MS} ms`,
    );
    this.name = "UpstreamNotReadyError";
  }
}

export function hostKeySignedTarget(
  hostKey: string,
  target: MachineAuthProxyTarget,
): MachineAuthProxyTarget {
  return {
    url: target.url,
    headers: { authorization: `Bearer ${hostKey}`, ...target.headers },
  };
}

export function signedMachineProxyTarget(args: {
  hostKey: string;
  target: MachineAuthProxyTarget;
  sharesServerDataDir: boolean;
}): MachineAuthProxyTarget {
  if (
    Object.keys(args.target.headers).length === 0 &&
    args.sharesServerDataDir &&
    isLoopbackHostname(new URL(args.target.url).hostname)
  ) {
    return args.target;
  }
  return hostKeySignedTarget(args.hostKey, args.target);
}

export interface PluginRouteAllowlist {
  admit(serverPath: string): boolean;
  allows(pathname: string): boolean;
}

const PLUGIN_ROUTE_PATHNAME = /^\/api\/v1\/plugins\/[^/?#]+\/http\/[^?#]+$/u;
const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/iu;

function requestPathname(target: string): string {
  return target.split("?", 1)[0] ?? target;
}

export function createPluginRouteAllowlist(): PluginRouteAllowlist {
  const admitted = new Set<string>();
  return {
    admit(serverPath) {
      const pathname = requestPathname(serverPath);
      if (
        !PLUGIN_ROUTE_PATHNAME.test(pathname) ||
        pathname
          .split("/")
          .slice(1)
          .some((segment) => segment === "" || DOT_SEGMENT.test(segment))
      ) {
        return false;
      }
      admitted.add(pathname);
      return true;
    },
    allows: (pathname) => admitted.has(pathname),
  };
}

const BROWSER_REQUEST_HEADERS = ["origin", "sec-fetch-site"] as const;

const REJECTED_SOCKET_MESSAGES = {
  400: "Bad Request",
  403: "Forbidden",
  405: "Method Not Allowed",
} as const;

type RejectedSocketStatus = keyof typeof REJECTED_SOCKET_MESSAGES;

function isBrowserRequest(headers: IncomingHttpHeaders): boolean {
  return BROWSER_REQUEST_HEADERS.some((name) => headers[name] !== undefined);
}

const LOOPBACK_AUTHORITY_HOSTNAMES = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
]);

function parseHostAuthority(
  host: string,
): { hostname: string; port: string } | null {
  try {
    const url = new URL(`http://${host}`);
    return url.username.length === 0 &&
      url.password.length === 0 &&
      url.pathname === "/" &&
      url.search.length === 0 &&
      url.hash.length === 0
      ? { hostname: url.hostname, port: url.port }
      : null;
  } catch {
    return null;
  }
}

function isProxyLoopbackAuthority(
  host: string | undefined,
  boundPort: number,
): boolean {
  if (host === undefined) {
    return false;
  }
  const parsed = parseHostAuthority(host);
  if (parsed === null) {
    return false;
  }
  const hostPort = parsed.port.length > 0 ? Number(parsed.port) : 80;
  return (
    hostPort === boundPort && LOOPBACK_AUTHORITY_HOSTNAMES.has(parsed.hostname)
  );
}

function isOriginFormTarget(target: string | undefined): target is string {
  return (
    target !== undefined && target.startsWith("/") && !target.startsWith("//")
  );
}

function writeRejectedSocket(
  socket: Duplex,
  status: RejectedSocketStatus,
): void {
  socket.end(
    `HTTP/1.1 ${status} ${REJECTED_SOCKET_MESSAGES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

function rejectedProxyStatus(
  request: IncomingMessage,
  boundPort: number | null,
  allowPath: ((pathname: string) => boolean) | undefined,
): Extract<RejectedSocketStatus, 400 | 403> | null {
  if (
    boundPort === null ||
    isBrowserRequest(request.headers) ||
    !isProxyLoopbackAuthority(request.headers.host, boundPort)
  ) {
    return 403;
  }
  if (!isOriginFormTarget(request.url)) {
    return 400;
  }
  if (allowPath !== undefined && !allowPath(requestPathname(request.url))) {
    return 403;
  }
  return null;
}

function openUpstreamRequest(
  request: IncomingMessage,
  target: ResolvedProxyTarget,
): http.ClientRequest {
  const requestFn =
    target.url.protocol === "https:" ? https.request : http.request;
  return requestFn({
    protocol: target.url.protocol,
    hostname: target.url.hostname,
    port: target.url.port,
    method: request.method,
    path: request.url,
    headers: {
      ...request.headers,
      host: target.url.host,
      ...target.headers,
    },
  });
}

function whenUpstreamReady(
  upstream: http.ClientRequest,
  target: ResolvedProxyTarget,
  onReady: () => void,
): void {
  upstream.once("socket", (socket) => {
    if (upstream.reusedSocket) {
      onReady();
      return;
    }
    const timer = setTimeout(
      () => upstream.destroy(new UpstreamNotReadyError()),
      UPSTREAM_READY_TIMEOUT_MS,
    );
    upstream.once("close", () => clearTimeout(timer));
    socket.once(
      target.url.protocol === "https:" ? "secureConnect" : "connect",
      () => {
        clearTimeout(timer);
        onReady();
      },
    );
  });
}

function shouldRetryUpstream(error: Error, attempt: number): boolean {
  return (
    error instanceof UpstreamNotReadyError && attempt < UPSTREAM_READY_ATTEMPTS
  );
}

function proxyRequest(args: {
  allowPath: ((pathname: string) => boolean) | undefined;
  boundPort: number | null;
  request: IncomingMessage;
  response: ServerResponse;
  target: ResolvedProxyTarget | null;
}): void {
  const rejectedStatus = rejectedProxyStatus(
    args.request,
    args.boundPort,
    args.allowPath,
  );
  if (rejectedStatus !== null) {
    args.response.writeHead(rejectedStatus).end();
    return;
  }
  if (args.target === null) {
    args.response.writeHead(502).end();
    return;
  }

  const target = args.target;
  let upstream: http.ClientRequest | null = null;
  args.response.once("close", () => {
    if (!args.response.writableFinished) upstream?.destroy();
  });
  const forward = (attempt: number): void => {
    const current = openUpstreamRequest(args.request, target);
    upstream = current;
    current.once("response", (upstreamResponse) => {
      args.response.writeHead(
        upstreamResponse.statusCode ?? 502,
        upstreamResponse.statusMessage,
        upstreamResponse.headers,
      );
      args.response.flushHeaders();
      upstreamResponse.on("error", () => args.response.destroy());
      upstreamResponse.on("close", () => {
        if (!upstreamResponse.complete) args.response.destroy();
      });
      upstreamResponse.pipe(args.response);
    });
    current.on("error", (error) => {
      if (args.response.destroyed) return;
      if (shouldRetryUpstream(error, attempt)) {
        forward(attempt + 1);
        return;
      }
      if (args.response.headersSent) {
        args.response.destroy();
        return;
      }
      args.response
        .writeHead(error instanceof UpstreamNotReadyError ? 504 : 502)
        .end();
    });
    whenUpstreamReady(current, target, () => args.request.pipe(current));
  };
  forward(1);
}

function proxyUpgrade(args: {
  allowPath: ((pathname: string) => boolean) | undefined;
  boundPort: number | null;
  clientSocket: Duplex;
  head: Buffer;
  request: IncomingMessage;
  target: ResolvedProxyTarget | null;
}): void {
  const rejectedStatus = rejectedProxyStatus(
    args.request,
    args.boundPort,
    args.allowPath,
  );
  if (rejectedStatus !== null) {
    writeRejectedSocket(args.clientSocket, rejectedStatus);
    return;
  }
  if (args.target === null) {
    writeRejectedSocket(args.clientSocket, 400);
    return;
  }

  const target = args.target;
  let upstreamRequest: http.ClientRequest | null = null;
  const forward = (attempt: number): void => {
    const current = openUpstreamRequest(args.request, target);
    upstreamRequest = current;
    current.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      upstreamSocket.on("error", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => args.clientSocket.destroy());
      args.clientSocket.on("close", () => upstreamSocket.destroy());
      if (args.clientSocket.destroyed) {
        upstreamSocket.destroy();
        return;
      }
      const statusLine = `HTTP/${response.httpVersion} ${response.statusCode ?? 101} ${response.statusMessage ?? "Switching Protocols"}\r\n`;
      const headerLines = response.rawHeaders
        .reduce<string[]>((lines, value, index) => {
          if (index % 2 === 0)
            lines.push(`${value}: ${response.rawHeaders[index + 1] ?? ""}\r\n`);
          return lines;
        }, [])
        .join("");
      args.clientSocket.write(`${statusLine}${headerLines}\r\n`);
      if (upstreamHead.length > 0) args.clientSocket.write(upstreamHead);
      if (args.head.length > 0) upstreamSocket.write(args.head);
      upstreamSocket.pipe(args.clientSocket).pipe(upstreamSocket);
    });
    current.on("response", () => writeRejectedSocket(args.clientSocket, 400));
    current.on("error", (error) => {
      if (!args.clientSocket.destroyed && shouldRetryUpstream(error, attempt)) {
        forward(attempt + 1);
        return;
      }
      args.clientSocket.destroy();
    });
    whenUpstreamReady(current, target, () => current.end());
  };
  args.clientSocket.on("error", () => args.clientSocket.destroy());
  args.clientSocket.on("close", () => upstreamRequest?.destroy());
  forward(1);
}

export async function startMachineAuthProxy(
  options: StartMachineAuthProxyOptions,
): Promise<MachineAuthProxy> {
  if (resolveProxyTarget(options.target()) === null) {
    throw new Error(
      `Unsupported machine proxy server protocol: ${new URL(options.target().url).protocol}`,
    );
  }
  const sockets = new Set<Socket>();
  let boundPort: number | null = null;
  const server = http.createServer((request, response) =>
    proxyRequest({
      allowPath: options.allowPath,
      boundPort,
      request,
      response,
      target: resolveProxyTarget(options.target()),
    }),
  );
  server.on("connect", (_request, socket) => writeRejectedSocket(socket, 405));
  server.on("upgrade", (request, socket, head) =>
    proxyUpgrade({
      allowPath: options.allowPath,
      boundPort,
      clientSocket: socket,
      head,
      request,
      target: resolveProxyTarget(options.target()),
    }),
  );
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port ?? 0, LOOPBACK_HOST);
  });

  const address = server.address() as AddressInfo;
  boundPort = address.port;
  return {
    serverUrl: `http://${LOOPBACK_HOST}:${address.port}`,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        for (const socket of sockets) socket.destroy();
      });
    },
  };
}
