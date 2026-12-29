import { parseJSONRPCMessage } from "@modelcontextprotocol/client";
import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/client";
import type { Client } from "@get-bb/plugin";
import type {
  HostLaunch,
  ProcessExit,
  StdioHost as StdioHostService,
} from "./contract.js";

export type StdioHost = Client<typeof StdioHostService>;

export interface ProcessEvents {
  started(pid: number): void;
  stderr(lines: readonly string[]): void;
  exited(exit: ProcessExit, stoppedByBb: boolean): void;
  activity(): void;
}

export interface HostProcessInput {
  hostId: string;
  session: string;
  launch: HostLaunch;
  digest: string;
  env: Record<string, string>;
  events: ProcessEvents;
  readWaitMs?: number;
}

interface Queued {
  text: string;
  resolve(): void;
  reject(error: Error): void;
}

const START_TIMEOUT_MS = 30_000;
const WRITE_BATCH = 64;

export class HostProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  readonly #host: StdioHost;
  readonly #input: HostProcessInput;
  readonly #readWaitMs: number;
  readonly #queue: Queued[] = [];
  #flushing = false;
  #started = false;
  #finished = false;
  #closing = false;
  #disconnected = false;
  #after = 0;
  readonly #pending = new Set<string>();

  constructor(host: StdioHost, input: HostProcessInput) {
    this.#host = host;
    this.#input = input;
    this.#readWaitMs = input.readWaitMs ?? 20_000;
  }

  async start(): Promise<void> {
    if (this.#started) throw new Error("the process was already started");
    this.#started = true;
    const { hostId, session, launch, digest, env } = this.#input;
    const { pid } = await this.#host.start(
      hostId,
      { session, hostId, launch, digest, env },
      { timeoutMs: START_TIMEOUT_MS },
    );
    this.#input.events.started(pid);
    void this.#read();
  }

  send(message: JSONRPCMessage): Promise<void> {
    if (this.#finished || this.#closing) {
      return Promise.reject(new Error("the process has stopped"));
    }
    this.#input.events.activity();
    if (
      "method" in message &&
      "id" in message &&
      message.method !== "subscriptions/listen"
    ) {
      this.#pending.add(String(message.id));
    }
    return new Promise<void>((resolve, reject) => {
      this.#queue.push({ text: JSON.stringify(message), resolve, reject });
      if (!this.#flushing) void this.#flush();
    });
  }

  idleSince(lastActivity: number): number {
    return this.#pending.size > 0 ? Number.POSITIVE_INFINITY : lastActivity;
  }

  async close(): Promise<void> {
    if (this.#finished) return;
    this.#closing = true;
    try {
      this.#disconnect();
    } finally {
      await this.#stop();
      this.#finish({ code: null, signal: null, error: null }, true);
    }
  }

  async #stop(): Promise<void> {
    const { hostId, session } = this.#input;
    try {
      await this.#host.stop(hostId, { session }, { timeoutMs: 15_000 });
    } catch {}
  }

  async #flush(): Promise<void> {
    this.#flushing = true;
    const { hostId, session } = this.#input;
    while (this.#queue.length > 0 && !this.#finished) {
      const batch = this.#queue.splice(0, WRITE_BATCH);
      try {
        await this.#host.write(hostId, {
          session,
          messages: batch.map((entry) => entry.text),
        });
        for (const entry of batch) entry.resolve();
      } catch (error) {
        const failure =
          error instanceof Error ? error : new Error(String(error));
        for (const entry of batch) entry.reject(failure);
      }
    }
    this.#flushing = false;
  }

  async #read(): Promise<void> {
    const { hostId, session, events } = this.#input;
    while (!this.#finished) {
      let result;
      try {
        result = await this.#host.read(
          hostId,
          { session, after: this.#after, waitMs: this.#readWaitMs },
          { timeoutMs: this.#readWaitMs + 15_000 },
        );
      } catch (error) {
        if (this.#finished) return;
        const reason = error instanceof Error ? error.message : String(error);
        this.onerror?.(new Error(`lost the process on the machine: ${reason}`));
        void this.#stop();
        this.#finish({ code: null, signal: null, error: reason }, false);
        return;
      }
      this.#after = result.next;
      if (result.stderr.length > 0) events.stderr(result.stderr);
      for (const text of result.messages) {
        let message: JSONRPCMessage;
        try {
          message = parseJSONRPCMessage(JSON.parse(text));
        } catch (error) {
          this.onerror?.(
            new Error(
              `the server sent something that is not JSON-RPC: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
          continue;
        }
        if (this.#disconnected) continue;
        events.activity();
        if (!("method" in message) && "id" in message) {
          this.#pending.delete(String(message.id));
        }
        this.onmessage?.(message);
      }
      if (result.exit !== null) {
        void this.#stop();
        this.#finish(result.exit, false);
        return;
      }
    }
  }

  #finish(exit: ProcessExit, stoppedByBb: boolean): void {
    if (this.#finished) return;
    this.#finished = true;
    for (const entry of this.#queue.splice(0)) {
      entry.reject(new Error("the process has stopped"));
    }
    this.#pending.clear();
    this.#input.events.exited(exit, stoppedByBb || this.#closing);
    this.#disconnect();
  }

  #disconnect(): void {
    if (this.#disconnected) return;
    this.#disconnected = true;
    this.onclose?.();
  }
}
