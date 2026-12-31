import type { ClientRequest } from "node:http";
import type { WebSocket } from "ws";
import type { HeaderPair } from "@bb/tunnel-contract";

const PAUSE_AT = 4 * 1024 * 1024;
const PAUSE_INTERVAL_BYTES = 2 * 1024 * 1024;
const PAUSE_MS = 16;
const DRAIN_GRACE_MS = 64;
const DRAIN_GRACE_BACKLOG = 20 * 1024 * 1024;
const DRAIN_GRACE_PROGRESS = 8 * 1024 * 1024;
const STREAM_BACKLOG = 32 * 1024 * 1024;
const SESSION_BACKLOG = 64 * 1024 * 1024;
const MIN_WRITE_COST = 4096;

export function declaredLength(headers: HeaderPair[]): number | undefined {
  let length: number | undefined;
  for (const [name, value] of headers) {
    if (name.toLowerCase() !== "content-length") continue;
    if (
      length !== undefined ||
      !/^\d+$/u.test(value) ||
      !Number.isSafeInteger(Number(value))
    ) {
      throw new Error("invalid upload content-length");
    }
    length = Number(value);
  }
  return length;
}

export class RequestUpload {
  private pending = 0;
  private sincePause = 0;
  private drainedBytes = 0;
  private releasePause: (() => void) | undefined;
  private finalByte: Buffer | undefined;

  constructor(
    private readonly request: ClientRequest,
    private remaining: number | undefined,
    private readonly tunnel: WebSocket,
    private readonly budget: { pending: number },
  ) {
    request.once("close", () => {
      budget.pending -= this.pending;
      this.pending = 0;
      this.releasePause?.();
    });
  }

  receive(data: Uint8Array | undefined): string | undefined {
    const { request, budget } = this;
    if (request.destroyed || request.writableEnded) return;
    if (data === undefined) {
      if (this.remaining) return "incomplete upload";
      request.end(this.finalByte);
      return;
    }
    if (data.byteLength === 0) return;
    if (this.remaining !== undefined) {
      if (data.byteLength > this.remaining)
        return "upload exceeds content-length";
      this.remaining -= data.byteLength;
      if (this.remaining === 0) {
        this.finalByte = Buffer.from(data.subarray(-1));
        data = data.subarray(0, -1);
        if (!data.byteLength) return;
      }
    }
    const bytes = data.byteLength;
    const cost = Math.max(MIN_WRITE_COST, bytes);
    if (
      this.pending + cost > STREAM_BACKLOG ||
      budget.pending + cost > SESSION_BACKLOG
    ) {
      return "origin upload backlog exceeded";
    }
    this.pending += cost;
    budget.pending += cost;
    this.sincePause += cost;
    let resume: (() => void) | undefined;
    const writable = request.write(data, () => {
      resume?.();
      if (!this.pending) return;
      this.pending -= cost;
      this.drainedBytes += bytes;
      budget.pending -= cost;
    });
    if (
      !writable &&
      this.pending >= PAUSE_AT &&
      this.sincePause >= PAUSE_INTERVAL_BYTES &&
      !this.tunnel.isPaused
    ) {
      this.sincePause = 0;
      resume = this.pauseUntilProgress();
    }
  }

  private pauseUntilProgress(): () => void {
    this.tunnel.pause();
    const release = () => {
      if (this.releasePause !== release) return;
      this.releasePause = undefined;
      clearTimeout(timer);
      this.tunnel.resume();
    };
    const allowDrainGrace =
      this.drainedBytes >= DRAIN_GRACE_PROGRESS &&
      this.pending >= DRAIN_GRACE_BACKLOG;
    const timer = setTimeout(
      release,
      allowDrainGrace ? DRAIN_GRACE_MS : PAUSE_MS,
    );
    this.releasePause = release;
    return release;
  }

  dispose(): void {
    this.releasePause?.();
    if (!this.request.writableFinished) this.request.destroy();
  }
}
