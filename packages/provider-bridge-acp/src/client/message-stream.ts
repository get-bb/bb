import type { AnyMessage, Stream } from "@agentclientprotocol/sdk";
import {
  readBoundedLines,
  serializeJsonRpcLine,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type { Readable, Writable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { isJsonObject } from "../session/decode.js";

export type AcpDiscardReason =
  | "not-json"
  | "not-a-message"
  | "unexpected-response";

export interface AcpMessageStreamOptions {
  input: Readable;
  output: Writable;
  closeOnInputEnd: boolean;
  onSessionUpdate(params: unknown): void;
  onNotification?(method: string, params: unknown): void;
  onDiscard(reason: AcpDiscardReason, line: string): void;
}

const SESSION_UPDATE_METHOD = "session/update";

type JsonRpcId = string | number;

function readId(message: Record<string, unknown>): JsonRpcId | undefined {
  const id = message["id"];
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

export function createAcpMessageStream(
  options: AcpMessageStreamOptions,
): Stream {
  const outstandingRequestIds = new Set<JsonRpcId>();

  let closed = false;

  function issuedRequestId(id: JsonRpcId): JsonRpcId | undefined {
    if (outstandingRequestIds.has(id)) {
      return id;
    }
    if (typeof id === "string" && id.trim() !== "") {
      const numericId = Number(id);
      if (outstandingRequestIds.has(numericId)) {
        return numericId;
      }
    }
    return undefined;
  }

  const lines = new ReadableStream<string>({
    start(controller) {
      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        controller.close();
      };
      readBoundedLines({
        input: options.input,
        onLine(line) {
          if (closed) return;
          controller.enqueue(line);
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            options.input.pause();
          }
        },
        onOverflow(bytes) {
          process.stderr.write(
            `acp bridge: dropped a ${bytes}-byte stdout line\n`,
          );
        },
        ...(options.closeOnInputEnd ? { onClose: close } : {}),
      });
      if (options.closeOnInputEnd) {
        options.input.on("error", close);
      }
    },
    pull() {
      options.input.resume();
    },
    cancel() {
      closed = true;
      options.input.resume();
    },
  });

  const readable = lines.pipeThrough(
    new TransformStream<string, AnyMessage>({
      transform(line, controller) {
        if (line.trim() === "") {
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          options.onDiscard("not-json", line);
          return;
        }
        if (!isJsonObject(parsed)) {
          options.onDiscard("not-a-message", line);
          return;
        }
        const method = parsed["method"];
        const id = readId(parsed);
        if (typeof method !== "string") {
          const issuedId = id === undefined ? undefined : issuedRequestId(id);
          if (issuedId === undefined) {
            options.onDiscard("unexpected-response", line);
            return;
          }
          outstandingRequestIds.delete(issuedId);
          parsed["id"] = issuedId;
        } else if (id === undefined) {
          options.onNotification?.(method, parsed["params"]);
          if (method === SESSION_UPDATE_METHOD) {
            options.onSessionUpdate(parsed["params"]);
            return;
          }
        }
        controller.enqueue(parsed as AnyMessage);
        if (typeof method !== "string") return nextTurn();
      },
    }),
  );

  const writable = new WritableStream<AnyMessage>({
    write(message) {
      if (options.output.destroyed || !options.output.writable) {
        throw new Error("ACP agent stdin is not writable");
      }
      if ("method" in message && "id" in message) {
        const id = message.id;
        if (typeof id === "string" || typeof id === "number") {
          outstandingRequestIds.add(id);
        }
      }
      options.output.write(`${serializeJsonRpcLine(message)}\n`);
    },
  });

  return { readable, writable };
}
