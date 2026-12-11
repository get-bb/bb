import { AsyncLocalStorage } from "node:async_hooks";
import type { LoggingLevel } from "@modelcontextprotocol/client";
import { z } from "zod";

export const LOG_LEVEL_KEY = "io.modelcontextprotocol/logLevel";

const LEVELS: readonly LoggingLevel[] = [
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
];

export const logLevelSchema = z.enum(LEVELS);

const messageSchema = z.object({
  method: z.literal("notifications/message"),
  params: z.looseObject({
    level: logLevelSchema,
    logger: z.string().optional(),
    data: z.unknown(),
  }),
});

export type LogMessage = z.infer<typeof messageSchema>["params"];

export interface LogRoute {
  threshold: LoggingLevel | undefined;
  upstreamLevel: LoggingLevel | undefined;
  send(message: LogMessage, slug: string): void;
}

const routes = new AsyncLocalStorage<LogRoute>();

export function withLogRoute<T>(route: LogRoute | null, run: () => T): T {
  return route === null ? routes.exit(run) : routes.run(route, run);
}

export function currentLogRoute(): LogRoute | undefined {
  return routes.getStore();
}

export function allows(
  level: LoggingLevel,
  threshold: LoggingLevel | undefined,
): boolean {
  return (
    threshold === undefined ||
    LEVELS.indexOf(level) >= LEVELS.indexOf(threshold)
  );
}

export function logLevelMeta(
  era: "modern" | "legacy" | undefined,
  forwarded: Record<string, unknown> = {},
): { _meta: Record<string, unknown> } | Record<string, never> {
  const level = routes.getStore()?.upstreamLevel;
  const meta =
    era === "modern" && level !== undefined
      ? { ...forwarded, [LOG_LEVEL_KEY]: level }
      : forwarded;
  return Object.keys(meta).length === 0 ? {} : { _meta: meta };
}

export function prefixedLogger(
  message: LogMessage,
  slug: string | null,
): LogMessage {
  if (slug === null) return message;
  return {
    ...message,
    logger: message.logger === undefined ? slug : slug + "/" + message.logger,
  };
}

function messageOf(event: string): LogMessage | null {
  const data = event
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (data === "") return null;
  try {
    const parsed = messageSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data.params : null;
  } catch {
    return null;
  }
}

export function watchLogs(
  onMessage: (message: LogMessage) => void,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let pending = "";
  return new TransformStream({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      const events = pending.split(/\r?\n\r?\n/u);
      pending = events.pop() ?? "";
      for (const event of events) {
        const message = messageOf(event);
        if (message !== null) onMessage(message);
      }
      controller.enqueue(chunk);
    },
  });
}

export function relayLogs(
  route: LogRoute,
  slug: string,
): TransformStream<Uint8Array, Uint8Array> {
  return watchLogs((message) => {
    if (allows(message.level, route.threshold)) route.send(message, slug);
  });
}
