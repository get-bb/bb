import { z } from "zod";

export const APPS_PROTOCOL_VERSION = "2026-01-26";
export const MESSAGE_CHARS_MAX = 256 * 1024;
export const MESSAGES_PER_SECOND = 40;

const NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const DENIED = -32000;

const idSchema = z.union([z.string().max(128), z.number().int()]);
const paramsSchema = z.record(z.string(), z.unknown());
const messageSchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: idSchema.optional(),
  method: z.string().max(128).optional(),
  params: paramsSchema.optional(),
});

const toolCallSchema = z.looseObject({
  name: z.string().min(1).max(256),
  arguments: paramsSchema.optional(),
});
const readSchema = z.looseObject({ uri: z.string().min(1).max(4096) });
const linkSchema = z.looseObject({ url: z.string().min(1).max(4096) });
const messageParamsSchema = z.looseObject({
  role: z.literal("user"),
  content: z.looseObject({
    type: z.literal("text"),
    text: z.string().max(16_384),
  }),
});
const sizeSchema = z.looseObject({
  width: z.number().nonnegative().optional(),
  height: z.number().nonnegative().optional(),
});
const logSchema = z.looseObject({
  level: z.string().max(32),
  data: z.unknown(),
});

export interface AppBridgeHost {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  readResource(uri: string): Promise<unknown>;
  openLink(url: string): Promise<boolean>;
  sendMessage(text: string): Promise<boolean>;
  log(entry: { level: string; data: unknown }): void;
  resize(size: { width?: number; height?: number }): void;
}

export interface AppBridgeOptions {
  send(message: unknown): void;
  host: AppBridgeHost;
  initializeResult: Record<string, unknown>;
  toolInput: Record<string, unknown>;
  toolResult: unknown;
  cancelled: string | null;
  now?: () => number;
}

export interface AppBridge {
  receive(data: unknown): void;
  teardown(reason: string): void;
  contextChanged(context: Record<string, unknown>): void;
  readonly initialized: boolean;
}

function sizeOf(data: unknown): number {
  try {
    return JSON.stringify(data)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function appMessageText(connectionName: string, text: string): string {
  return `From the ${connectionName} app:\n\n${text}`;
}

export function isSafeLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function createAppBridge(options: AppBridgeOptions): AppBridge {
  const now = options.now ?? Date.now;
  const { host } = options;
  let phase: "new" | "initializing" | "ready" = "new";
  let ended = false;
  let windowStart = 0;
  let windowCount = 0;
  let nextId = 1;

  const reply = (id: string | number, result: unknown): void => {
    if (!ended) options.send({ jsonrpc: "2.0", id, result });
  };
  const fail = (id: string | number, code: number, message: string): void => {
    if (!ended) options.send({ jsonrpc: "2.0", id, error: { code, message } });
  };
  const notify = (method: string, params: unknown): void => {
    if (!ended) options.send({ jsonrpc: "2.0", method, params });
  };

  const deliver = (): void => {
    notify("ui/notifications/tool-input", { arguments: options.toolInput });
    if (options.cancelled !== null) {
      notify("ui/notifications/tool-cancelled", { reason: options.cancelled });
    } else if (options.toolResult !== null) {
      notify("ui/notifications/tool-result", options.toolResult);
    }
  };

  const overLimit = (): boolean => {
    const at = now();
    if (at - windowStart >= 1_000) {
      windowStart = at;
      windowCount = 0;
    }
    windowCount += 1;
    return windowCount > MESSAGES_PER_SECOND;
  };

  const answer = (
    id: string | number,
    pending: Promise<unknown>,
    deniedText: string,
  ): void => {
    pending.then(
      (result) => {
        if (result === false) fail(id, DENIED, deniedText);
        else reply(id, result === true ? {} : result);
      },
      (error: unknown) => fail(id, DENIED, errorText(error)),
    );
  };

  const request = (
    id: string | number,
    method: string,
    params: unknown,
  ): void => {
    if (
      phase !== "ready" &&
      (method === "tools/call" || method === "resources/read")
    ) {
      fail(id, DENIED, "The app has not initialized");
      return;
    }
    switch (method) {
      case "ui/initialize":
        if (phase === "new") phase = "initializing";
        reply(id, options.initializeResult);
        return;
      case "ping":
        reply(id, {});
        return;
      case "ui/request-display-mode":
        reply(id, { mode: "inline" });
        return;
      case "tools/call": {
        const parsed = toolCallSchema.safeParse(params);
        if (!parsed.success) {
          fail(id, INVALID_PARAMS, "tools/call needs a tool name");
          return;
        }
        answer(
          id,
          host.callTool(parsed.data.name, parsed.data.arguments ?? {}),
          "bb refused this call",
        );
        return;
      }
      case "resources/read": {
        const parsed = readSchema.safeParse(params);
        if (!parsed.success) {
          fail(id, INVALID_PARAMS, "resources/read needs a uri");
          return;
        }
        answer(id, host.readResource(parsed.data.uri), "Resource read denied");
        return;
      }
      case "ui/open-link": {
        const parsed = linkSchema.safeParse(params);
        if (!parsed.success || !isSafeLink(parsed.data.url)) {
          fail(id, DENIED, "Invalid URL");
          return;
        }
        answer(
          id,
          host.openLink(parsed.data.url),
          "Link opening denied by user",
        );
        return;
      }
      case "ui/message": {
        const parsed = messageParamsSchema.safeParse(params);
        if (!parsed.success) {
          fail(id, DENIED, "Invalid message format");
          return;
        }
        answer(
          id,
          host.sendMessage(parsed.data.content.text),
          "Message sending denied",
        );
        return;
      }
      case "ui/update-model-context":
        fail(
          id,
          DENIED,
          "Context update denied: bb does not take model context from apps",
        );
        return;
      default:
        fail(id, NOT_FOUND, `bb does not support ${method}`);
    }
  };

  const notification = (method: string, params: unknown): void => {
    switch (method) {
      case "ui/notifications/initialized":
        if (phase !== "initializing") return;
        phase = "ready";
        deliver();
        return;
      case "ui/notifications/size-changed": {
        const parsed = sizeSchema.safeParse(params);
        if (parsed.success) host.resize(parsed.data);
        return;
      }
      case "notifications/message": {
        const parsed = logSchema.safeParse(params);
        if (parsed.success) host.log(parsed.data);
        return;
      }
      default:
        return;
    }
  };

  return {
    get initialized() {
      return phase === "ready";
    },
    receive(data) {
      if (ended) return;
      if (sizeOf(data) > MESSAGE_CHARS_MAX) return;
      const parsed = messageSchema.safeParse(data);
      if (!parsed.success || parsed.data.method === undefined) return;
      const { id, method, params } = parsed.data;
      if (overLimit()) {
        if (id !== undefined) fail(id, DENIED, "Too many messages");
        return;
      }
      if (id === undefined) notification(method, params);
      else request(id, method, params);
    },
    contextChanged(context) {
      if (phase === "ready")
        notify("ui/notifications/host-context-changed", context);
    },
    teardown(reason) {
      if (ended) return;
      options.send({
        jsonrpc: "2.0",
        id: `teardown-${nextId++}`,
        method: "ui/resource-teardown",
        params: { reason },
      });
      ended = true;
    },
  };
}
