import {
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction, TcpNetConnectOpts } from "node:net";
import { COMPRESSIBLE_CONTENT_TYPE_REGEX } from "hono/utils/compress";
import { WebSocket as NodeWebSocket } from "ws";
import {
  HEARTBEAT_REQUEST,
  HEARTBEAT_RESPONSE,
  chunkBody,
  decodeFrame,
  encodeFrame,
  type Frame,
  type HeaderPair,
  type OpenHttpFrame,
  type OpenWsFrame,
} from "@bb/tunnel-contract";
import { headersForLoopbackRequest } from "./headers.js";
import type { TunnelClientLogger } from "./logger.js";

const HEARTBEAT_INTERVAL_MS = 20_000;
const HEARTBEAT_DEADLINE_MS = 60_000;
const HEARTBEAT_LATE_TICK_MS = HEARTBEAT_INTERVAL_MS + 5_000;
const SEND_BUFFER_HIGH_WATER_BYTES = 1024 * 1024;
const SEND_BUFFER_POLL_MS = 10;
const REFUSED_ORIGIN_COOLDOWN_MS = 1_000;
const MAX_REFUSED_ORIGINS = 1024;
const SHARED_PORT_ADDRESS_TIMEOUT_MS = 10_000;

const lookupLoopback: LookupFunction = (_hostname, _options, callback) =>
  callback(null, [
    { address: "127.0.0.1", family: 4 },
    { address: "::1", family: 6 },
  ]);

const UNREGISTERED_PORT_BODY = "this port is not shared";
const textEncoder = new TextEncoder();
const INITIAL_THREAD_LOAD_PATH =
  /^\/api\/v1\/threads\/[^/]+\/(?:timeline|conversation-outline)(?:\?|$)/u;

interface OriginDial {
  origin: string;
  options: Pick<
    TcpNetConnectOpts,
    "autoSelectFamily" | "autoSelectFamilyAttemptTimeout" | "lookup"
  >;
}

function originDial(target: string | undefined, origin: string): OriginDial {
  if (target === undefined) {
    return { origin: origin.replace(/\/$/u, ""), options: {} };
  }
  const url = new URL(origin);
  url.hostname = "localhost";
  return {
    origin: url.origin,
    options: {
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: SHARED_PORT_ADDRESS_TIMEOUT_MS,
      lookup: lookupLoopback,
    },
  };
}

function originError(error: unknown): Error {
  const cause = error instanceof AggregateError ? error.errors[0] : error;
  return cause instanceof Error ? cause : new Error(String(cause));
}

interface OriginHttpRequestArgs {
  body: Buffer | undefined;
  dial: OriginDial["options"];
  headers: Record<string, string>;
  method: string;
  signal: AbortSignal;
  url: URL;
}

function frameBodyHeaders(
  headers: Record<string, string>,
  body: Buffer | undefined,
): Record<string, string> {
  if (body === undefined) return headers;
  return { ...headers, "Content-Length": String(body.byteLength) };
}

export function requestOriginHttp(
  args: OriginHttpRequestArgs,
): Promise<IncomingMessage> {
  const request = args.url.protocol === "https:" ? httpsRequest : httpRequest;
  const options: RequestOptions = {
    ...args.dial,
    headers: frameBodyHeaders(args.headers, args.body),
    method: args.method,
    signal: args.signal,
  };
  return new Promise<IncomingMessage>((resolve, reject) => {
    const originRequest = request(args.url, options, resolve);
    originRequest.once("error", reject);
    originRequest.end(args.body);
  });
}

function responseHeaderPairs(response: IncomingMessage): HeaderPair[] {
  const headers: HeaderPair[] = [];
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    const name = response.rawHeaders[index];
    const value = response.rawHeaders[index + 1];
    if (name !== undefined && value !== undefined) {
      headers.push([name, value]);
    }
  }
  return headers;
}

function isCompressibleBody(response: IncomingMessage): boolean {
  const encoding = response.headers["content-encoding"];
  if (encoding !== undefined && encoding.trim().toLowerCase() !== "identity") {
    return false;
  }
  const contentType = response.headers["content-type"];
  return (
    contentType !== undefined &&
    COMPRESSIBLE_CONTENT_TYPE_REGEX.test(contentType)
  );
}

function isInitialThreadLoad(path: string): boolean {
  if (!INITIAL_THREAD_LOAD_PATH.test(path)) {
    return false;
  }
  return !new URL(path, "http://bb.local").searchParams.has("afterSequence");
}

function roundDurationMs(durationMs: number): number {
  return Math.round(durationMs * 10) / 10;
}

export function isBareBbRealtimeWs(
  path: string,
  target: string | undefined,
): boolean {
  if (target !== undefined) return false;
  return path === "/ws" || path.startsWith("/ws?") || path.startsWith("/ws/");
}

interface HttpStream {
  meta: OpenHttpFrame;
  chunks: Buffer[];
  abort: AbortController;
}
interface WsStream {
  socket: NodeWebSocket;
  buffered: Frame[];
  open: boolean;
  countsAsRemoteClient: boolean;
}

interface ResolvedStreamOrigin {
  origin: string;
  publicOrigin: string;
  host?: string;
  headers?: Readonly<Record<string, string>>;
}

export interface TunnelSessionSnapshot {
  openHttpStreams: number;
  openWsStreams: number;
  bytesReceived: number;
  bytesSent: number;
  lastReceivedAgeMs: number | null;
  lastSentAgeMs: number | null;
  bufferedBytes: number;
}

export type StreamOriginResult =
  | { kind: "ok"; resolved: ResolvedStreamOrigin }
  | { kind: "unregistered" };

interface TunnelSessionOptions {
  tunnel: NodeWebSocket;
  log: TunnelClientLogger;
  resolveOrigin: (target: string | undefined) => StreamOriginResult;
  onRemoteClientsChange?: (remoteClients: number) => void;
  onActivity?: (at: number) => void;
  monotonicNow?: () => number;
}

export class TunnelSession {
  private readonly refusedOrigins = new Map<
    string,
    { retryAt: number; reason: string }
  >();
  private readonly httpStreams = new Map<number, HttpStream>();
  private readonly wsStreams = new Map<number, WsStream>();
  private lastAck = Date.now();
  private lastReceivedAckAt: number | null = null;
  private lastHeartbeatTickAt = 0;
  private stallGraceSinceAck = false;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private remoteClientCount = 0;
  private bytesReceived = 0;
  private bytesSent = 0;
  private lastReceivedAt: number | null = null;
  private lastSentAt: number | null = null;
  lastRemoteActivityAt: number | null = null;

  private readonly onMessage = (data: Buffer, isBinary: boolean): void => {
    this.bytesReceived += data.byteLength;
    this.lastReceivedAt = Date.now();
    if (!isBinary) {
      if (data.toString() === HEARTBEAT_RESPONSE) {
        this.lastAck = Date.now();
        this.lastReceivedAckAt = this.lastAck;
        this.stallGraceSinceAck = false;
      }
      return;
    }
    try {
      this.onFrame(decodeFrame(data));
    } catch (error) {
      this.options.log.warn(`tunnel bad frame: ${String(error)}`);
    }
  };

  private readonly onClose = (): void => this.dispose();

  constructor(private readonly options: TunnelSessionOptions) {}

  get remoteClients(): number {
    return this.remoteClientCount;
  }

  get lastHeartbeatAckAt(): number | null {
    return this.lastReceivedAckAt;
  }

  snapshot(now: number): TunnelSessionSnapshot {
    return {
      openHttpStreams: this.httpStreams.size,
      openWsStreams: this.wsStreams.size,
      bytesReceived: this.bytesReceived,
      bytesSent: this.bytesSent,
      lastReceivedAgeMs:
        this.lastReceivedAt === null ? null : now - this.lastReceivedAt,
      lastSentAgeMs: this.lastSentAt === null ? null : now - this.lastSentAt,
      bufferedBytes: this.options.tunnel.bufferedAmount,
    };
  }

  start(): void {
    const { tunnel } = this.options;
    const monotonicNow = this.options.monotonicNow ?? (() => performance.now());
    this.lastAck = Date.now();
    this.lastReceivedAckAt = null;
    this.lastHeartbeatTickAt = monotonicNow();
    this.heartbeat = setInterval(() => {
      const tickAt = monotonicNow();
      const tickGapMs = tickAt - this.lastHeartbeatTickAt;
      this.lastHeartbeatTickAt = tickAt;
      const now = Date.now();
      if (tickGapMs > HEARTBEAT_LATE_TICK_MS && !this.stallGraceSinceAck) {
        this.options.log.warn(
          `event loop stalled for ${Math.round(tickGapMs / 1000)}s; restarting the tunnel heartbeat deadline`,
        );
        this.lastAck = now;
        this.stallGraceSinceAck = true;
      } else if (now - this.lastAck > HEARTBEAT_DEADLINE_MS) {
        this.options.log.warn("tunnel heartbeat missed; reconnecting");
        tunnel.terminate();
        return;
      }
      this.sendRaw(
        HEARTBEAT_REQUEST,
        Buffer.byteLength(HEARTBEAT_REQUEST),
        true,
      );
    }, HEARTBEAT_INTERVAL_MS);

    tunnel.on("message", this.onMessage);
    tunnel.on("close", this.onClose);
  }

  dispose(): void {
    this.options.tunnel.off("message", this.onMessage);
    this.options.tunnel.off("close", this.onClose);
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const s of this.httpStreams.values()) s.abort.abort();
    for (const s of this.wsStreams.values())
      s.socket.close(1001, "tunnel closed");
    this.refusedOrigins.clear();
    this.httpStreams.clear();
    this.wsStreams.clear();
    this.setRemoteClients(0);
  }

  private noteActivity(): void {
    const at = Date.now();
    this.lastRemoteActivityAt = at;
    this.options.onActivity?.(at);
  }

  private setRemoteClients(next: number): void {
    const prev = this.remoteClientCount;
    this.remoteClientCount = next;
    if ((prev === 0) !== (next === 0)) {
      this.options.onRemoteClientsChange?.(next);
    }
  }

  private adjustRemoteClients(delta: number): void {
    this.setRemoteClients(Math.max(0, this.remoteClientCount + delta));
  }

  private send(frame: Frame): void {
    this.sendFrame(frame, true);
  }

  private sendFrame(frame: Frame, compress: boolean): void {
    if (this.options.tunnel.readyState === NodeWebSocket.OPEN) {
      const encoded = encodeFrame(frame);
      this.sendRaw(encoded, encoded.byteLength, compress);
    }
  }

  private async waitForSendBuffer(signal: AbortSignal): Promise<void> {
    const { tunnel } = this.options;
    while (
      !signal.aborted &&
      tunnel.readyState === NodeWebSocket.OPEN &&
      tunnel.bufferedAmount > SEND_BUFFER_HIGH_WATER_BYTES
    ) {
      await new Promise((resolve) => setTimeout(resolve, SEND_BUFFER_POLL_MS));
    }
  }

  private sendRaw(
    data: string | Uint8Array,
    byteLength: number,
    compress: boolean,
  ): void {
    this.options.tunnel.send(data, { compress });
    this.bytesSent += byteLength;
    this.lastSentAt = Date.now();
  }

  private onFrame(frame: Frame): void {
    this.noteActivity();
    switch (frame.type) {
      case "open-http": {
        if (this.rejectRefusedOrigin(frame.streamId, frame.target)) return;
        const stream: HttpStream = {
          meta: frame,
          chunks: [],
          abort: new AbortController(),
        };
        this.httpStreams.set(frame.streamId, stream);
        if (!frame.hasBody) void this.executeHttp(frame.streamId, stream);
        return;
      }
      case "body-chunk":
        this.httpStreams
          .get(frame.streamId)
          ?.chunks.push(Buffer.from(frame.data));
        return;
      case "body-end": {
        const s = this.httpStreams.get(frame.streamId);
        if (s) void this.executeHttp(frame.streamId, s);
        return;
      }
      case "open-ws":
        this.openOriginWs(frame);
        return;
      case "ws-data": {
        const s = this.wsStreams.get(frame.streamId);
        if (!s) return;
        if (!s.open) {
          s.buffered.push(frame);
          return;
        }
        s.socket.send(
          frame.isBinary ? frame.data : Buffer.from(frame.data).toString(),
        );
        return;
      }
      case "close-stream": {
        const h = this.httpStreams.get(frame.streamId);
        if (h) {
          h.abort.abort();
          this.httpStreams.delete(frame.streamId);
          return;
        }
        const w = this.wsStreams.get(frame.streamId);
        if (w) {
          w.socket.close(frame.code, frame.reason);
          this.forgetWsStream(frame.streamId, w);
        }
        return;
      }
      case "resp-head":
      case "ws-open-ack":
        return;
    }
  }

  private forgetWsStream(streamId: number, stream: WsStream): void {
    if (!this.wsStreams.delete(streamId)) return;
    if (stream.countsAsRemoteClient) this.adjustRemoteClients(-1);
  }

  private rejectUnregisteredHttp(streamId: number): void {
    const body = textEncoder.encode(UNREGISTERED_PORT_BODY);
    this.send({
      type: "resp-head",
      streamId,
      status: 404,
      headers: [["content-type", "text/plain; charset=utf-8"]],
    });
    for (const c of chunkBody(streamId, body)) this.send(c);
    this.send({ type: "body-end", streamId });
  }

  private rejectRefusedOrigin(
    streamId: number,
    target: string | undefined,
  ): boolean {
    if (target === undefined) return false;
    const result = this.options.resolveOrigin(target);
    if (result.kind !== "ok") return false;
    const refused = this.refusedOrigins.get(result.resolved.origin);
    if (!refused) return false;
    const now = this.options.monotonicNow?.() ?? performance.now();
    if (now >= refused.retryAt) {
      refused.retryAt = now + REFUSED_ORIGIN_COOLDOWN_MS;
      return false;
    }
    this.send({
      type: "close-stream",
      streamId,
      code: 1011,
      reason: refused.reason,
    });
    return true;
  }

  private recordOriginFailure(
    target: string | undefined,
    origin: string,
    error: unknown,
  ): boolean {
    if (
      target === undefined ||
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ECONNREFUSED"
    )
      return false;
    if (
      !this.refusedOrigins.has(origin) &&
      this.refusedOrigins.size >= MAX_REFUSED_ORIGINS
    ) {
      const oldest = this.refusedOrigins.keys().next().value;
      if (oldest !== undefined) this.refusedOrigins.delete(oldest);
    }
    if (!this.refusedOrigins.has(origin)) {
      this.options.log.warn(
        `exposed origin ${origin} entered cooldown: ${String(error)}`,
      );
    }
    this.refusedOrigins.set(origin, {
      retryAt:
        (this.options.monotonicNow?.() ?? performance.now()) +
        REFUSED_ORIGIN_COOLDOWN_MS,
      reason: String(error),
    });
    return true;
  }

  private async executeHttp(
    streamId: number,
    stream: HttpStream,
  ): Promise<void> {
    const { meta } = stream;
    const originResult = this.options.resolveOrigin(meta.target);
    if (originResult.kind === "unregistered") {
      this.rejectUnregisteredHttp(streamId);
      this.httpStreams.delete(streamId);
      return;
    }
    const { resolved } = originResult;
    const headers = headersForLoopbackRequest(meta.headers, {
      publicOrigin: resolved.publicOrigin,
      loopbackOrigin: new URL(resolved.origin).origin,
      ...(resolved.host !== undefined ? { host: resolved.host } : {}),
      ...(resolved.headers !== undefined ? { headers: resolved.headers } : {}),
    });
    try {
      const startedAt = performance.now();
      const body = meta.hasBody ? Buffer.concat(stream.chunks) : undefined;
      const dial = originDial(meta.target, resolved.origin);
      const res = await requestOriginHttp({
        url: new URL(`${dial.origin}${meta.path}`),
        dial: dial.options,
        method: meta.method,
        headers,
        body,
        signal: stream.abort.signal,
      });
      this.refusedOrigins.delete(resolved.origin);
      const originTtfbMs = performance.now() - startedAt;
      const respHeaders = responseHeaderPairs(res);
      const initialThreadLoad = isInitialThreadLoad(meta.path);
      if (initialThreadLoad) {
        respHeaders.push([
          "server-timing",
          `bb_connect_origin;dur=${roundDurationMs(originTtfbMs)}`,
        ]);
      }
      this.send({
        type: "resp-head",
        streamId,
        status: res.statusCode ?? 502,
        headers: respHeaders,
      });
      const compressBody = isCompressibleBody(res);
      let responseBytes = 0;
      for await (const chunk of res) {
        const value =
          chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk));
        responseBytes += value.byteLength;
        for (const frame of chunkBody(streamId, value)) {
          this.sendFrame(frame, compressBody);
        }
        await this.waitForSendBuffer(stream.abort.signal);
      }
      this.send({ type: "body-end", streamId });
      if (initialThreadLoad) {
        const totalMs = performance.now() - startedAt;
        this.options.log.info?.(
          [
            "bb connect thread load",
            `path=${meta.path}`,
            `status=${res.statusCode ?? 502}`,
            `originTtfbMs=${roundDurationMs(originTtfbMs)}`,
            `originBodyMs=${roundDurationMs(totalMs - originTtfbMs)}`,
            `totalMs=${roundDurationMs(totalMs)}`,
            `responseBytes=${responseBytes}`,
            `contentEncoding=${res.headers["content-encoding"] ?? "identity"}`,
          ].join(" "),
        );
      }
    } catch (error) {
      const e = originError(error);
      if (!stream.abort.signal.aborted) {
        if (!this.recordOriginFailure(meta.target, resolved.origin, e))
          this.options.log.warn(
            `origin http error on ${meta.method} ${new URL(meta.path, "http://bb.local").pathname}: ${String(e)}`,
          );
        this.send({
          type: "close-stream",
          streamId,
          code: 1011,
          reason: String(e),
        });
      }
    } finally {
      this.httpStreams.delete(streamId);
    }
  }

  private openOriginWs(frame: OpenWsFrame): void {
    if (this.rejectRefusedOrigin(frame.streamId, frame.target)) return;
    const originResult = this.options.resolveOrigin(frame.target);
    if (originResult.kind === "unregistered") {
      this.send({
        type: "close-stream",
        streamId: frame.streamId,
        code: 1008,
        reason: UNREGISTERED_PORT_BODY,
      });
      return;
    }
    const { resolved } = originResult;
    const dial = originDial(frame.target, resolved.origin);
    const wsOrigin = dial.origin.replace(/^http/, "ws");
    const headers = headersForLoopbackRequest(frame.headers, {
      publicOrigin: resolved.publicOrigin,
      loopbackOrigin: new URL(resolved.origin).origin,
      ...(resolved.host !== undefined ? { host: resolved.host } : {}),
      ...(resolved.headers !== undefined ? { headers: resolved.headers } : {}),
    });
    const countsAsRemoteClient = isBareBbRealtimeWs(frame.path, frame.target);
    let socket: NodeWebSocket;
    try {
      socket = new NodeWebSocket(`${wsOrigin}${frame.path}`, frame.protocols, {
        ...dial.options,
        headers,
        perMessageDeflate: false,
      });
    } catch (e) {
      this.send({
        type: "close-stream",
        streamId: frame.streamId,
        code: 1011,
        reason: String(e),
      });
      return;
    }
    const stream: WsStream = {
      socket,
      buffered: [],
      open: false,
      countsAsRemoteClient,
    };
    this.wsStreams.set(frame.streamId, stream);
    if (countsAsRemoteClient) this.adjustRemoteClients(1);

    socket.on("open", () => {
      this.refusedOrigins.delete(resolved.origin);
      stream.open = true;
      this.send({
        type: "ws-open-ack",
        streamId: frame.streamId,
        protocol: socket.protocol || null,
      });
      for (const b of stream.buffered) this.onFrame(b);
      stream.buffered = [];
    });
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      this.send({
        type: "ws-data",
        streamId: frame.streamId,
        isBinary,
        data: isBinary
          ? new Uint8Array(data)
          : new Uint8Array(Buffer.from(data.toString())),
      });
    });
    socket.on("close", (code: number, reason: Buffer) => {
      if (this.wsStreams.has(frame.streamId)) {
        this.forgetWsStream(frame.streamId, stream);
        this.send({
          type: "close-stream",
          streamId: frame.streamId,
          code: code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
          reason: reason.toString(),
        });
      }
    });
    socket.on("error", (error: Error) => {
      const e = originError(error);
      if (!this.recordOriginFailure(frame.target, resolved.origin, e))
        this.options.log.warn(`origin ws error on ${frame.path}: ${e.message}`);
    });
  }
}
