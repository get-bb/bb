import { z } from "zod";
import { jsonValueSchema, type JsonValue } from "@bb/domain";
import {
  appCatalogSchema,
  appReadRepliesSchema,
  appRequestSchema,
  appUpdateSchema,
  type AppRequest,
} from "@bb/domain/plugin-app-services";
import { fetchWithAppSurface } from "./app-surface";
import { requestResponse } from "./api";

type Call = { binding: string; member: string; args: JsonValue[] };
type Read = {
  call: Call;
  signal: AbortSignal;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};
type Watch = {
  binding: string;
  member: string;
  kind: "state" | "event";
  listeners: Set<(value: unknown) => void>;
  connected: boolean;
  dirty: boolean;
};
const output = z.strictObject({ result: jsonValueSchema });
const target = (binding: string, member: string) => binding + "/" + member;
export function appServiceRequest(body: AppRequest, signal: AbortSignal) {
  return requestResponse(
    fetchWithAppSurface("/api/v1/plugins/services/apps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(appRequestSchema.parse(body)),
      signal,
    }),
  );
}

export class AppServiceClient {
  private readonly watches = new Map<string, Watch>();
  private queue: Read[] = [];
  private stream?: AbortController;
  private scheduled = false;
  private retry?: ReturnType<typeof setTimeout>;
  private failures = 0;
  constructor(
    private readonly reconcile: () => void,
    private readonly send = appServiceRequest,
  ) {}
  async describe(signal: AbortSignal) {
    const response = await this.send({ kind: "describe" }, signal);
    return appCatalogSchema.parse(await response.json());
  }
  async call(
    binding: string,
    member: string,
    kind: "state" | "method",
    args: unknown[],
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const call = {
      binding,
      member,
      args: z.array(jsonValueSchema).parse(args),
    };
    if (kind === "method") {
      const response = await this.send({ kind, ...call }, signal);
      const result = output.parse(await response.json());
      signal.throwIfAborted();
      return result.result;
    }
    return new Promise<unknown>((resolve, reject) => {
      if (!this.queue.length) queueMicrotask(() => this.flush());
      this.queue.push({ call, signal, resolve, reject });
    });
  }
  private flush() {
    const queue = this.queue.splice(0).filter((read) => {
      if (read.signal.aborted) {
        read.reject(read.signal.reason);
        return false;
      }
      const watch = this.watches.get(
        target(read.call.binding, read.call.member),
      );
      if (watch && !watch.connected) watch.dirty = true;
      return true;
    });
    const groups = new Map<string, Read[]>();
    for (const read of queue) {
      const { binding } = read.call;
      const group = groups.get(binding) ?? [];
      group.push(read);
      groups.set(binding, group);
    }
    for (const group of groups.values())
      for (let i = 0; i < group.length; i += 128)
        void this.batch(group.slice(i, i + 128));
  }
  private async batch(entries: Read[]) {
    const controller = new AbortController();
    const onAbort = () => {
      if (entries.every((r) => r.signal.aborted)) controller.abort();
    };
    const signals = new Set(entries.map((r) => r.signal));
    for (const signal of signals)
      signal.addEventListener("abort", onAbort, { once: true });
    try {
      const reads = entries.map(({ call }, i) => ({ ...call, key: String(i) }));
      const res = await this.send({ kind: "state", reads }, controller.signal);
      const replies = appReadRepliesSchema.parse(await res.json());
      const keyed = new Map(replies.map((reply) => [reply.key, reply]));
      if (
        keyed.size !== entries.length ||
        replies.length !== entries.length ||
        reads.some((read) => !keyed.has(read.key))
      )
        throw Error("Invalid app read reply keys");
      entries.forEach(({ resolve, reject, signal }, i) => {
        const reply = keyed.get(String(i))!;
        if (signal.aborted) reject(signal.reason);
        else if ("error" in reply) reject(Error(reply.error));
        else resolve(reply.data);
      });
    } catch (error) {
      for (const { reject } of entries) reject(error);
    } finally {
      for (const signal of signals)
        signal.removeEventListener("abort", onAbort);
    }
  }
  watch(
    binding: string,
    member: string,
    kind: "event" | "state",
    receive: (value: unknown) => void,
  ) {
    const id = target(binding, member);
    let watcher = this.watches.get(id);
    if (!watcher) {
      watcher = {
        binding,
        member,
        kind,
        listeners: new Set(),
        connected: false,
        dirty: false,
      };
      this.watches.set(id, watcher);
      this.schedule();
    }
    const registered = (value: unknown) => receive(value);
    watcher.listeners.add(registered);
    return () => {
      if (watcher.listeners.delete(registered) && !watcher.listeners.size) {
        this.watches.delete(id);
        this.schedule();
      }
    };
  }
  reconnect() {
    if (this.watches.size) this.schedule();
  }
  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    clearTimeout(this.retry);
    this.stream?.abort();
    for (const w of this.watches.values()) {
      if (w.connected) w.dirty = true;
      w.connected = false;
    }
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.watches.size) return;
      const controller = new AbortController();
      this.stream = controller;
      const watches = [...this.watches.values()];
      for (let i = 0; i < watches.length; i += 256) {
        void this.consume(watches.slice(i, i + 256), controller.signal).catch(
          () => {
            if (controller.signal.aborted) return;
            controller.abort();
            for (const w of this.watches.values()) {
              w.connected = false;
              w.dirty = true;
            }
            this.reconcile();
            this.retry = setTimeout(
              () => this.schedule(),
              Math.min(10000, 250 * 2 ** this.failures++),
            );
          },
        );
      }
    });
  }
  private async consume(group: Watch[], signal: AbortSignal) {
    const targets = group.map(({ binding, member }) => ({ binding, member }));
    const allowed = new Map(group.map((w) => [target(w.binding, w.member), w]));
    const response = await this.send({ kind: "watch", targets }, signal);
    if (!response.body) throw Error("Missing app service stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let ready = false;
    let buffer = "";
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) throw Error("App service stream ended");
        signal.throwIfAborted();
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          signal.throwIfAborted();
          const message = appUpdateSchema.parse(
            JSON.parse(buffer.slice(0, end)),
          );
          buffer = buffer.slice(end + 1);
          if (message.kind === "ready") {
            if (ready) throw Error("Duplicate app stream ready");
            this.failures = 0;
            ready = true;
            for (const w of group) {
              w.connected = true;
              if (w.dirty && w.kind === "state")
                for (const fn of w.listeners) fn(undefined);
              w.dirty = false;
            }
            continue;
          }
          const watch = allowed.get(target(message.binding, message.member));
          if (!ready || !watch) throw Error("Unexpected app service update");
          for (const fn of watch.listeners) fn(message.value);
        }
      }
    } finally {
      await reader.cancel();
    }
  }
}
