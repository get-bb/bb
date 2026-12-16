import { defineService, local } from "./contract.js";
import type { Json } from "./schema.js";
import type {
  TurnExecution,
  TurnInput,
  QueueWait,
  QueuedMessage,
} from "./queue.js";

export type ExecutionDefaults = TurnExecution & {
  source: "client/thread/start" | "client/turn/requested" | "client/turn/start";
  seq?: number;
};
export type SendInput = TurnInput & {
  mode:
    | "queue-if-active"
    | "steer-if-active"
    | "steer-if-supported"
    | "auto"
    | "start"
    | "steer";
  pluginSubmission?: { pluginId: string; data: Json };
  sendAt?: number;
  compactFirst?: true;
};
export type SendReceipt = { ok: true } & (
  | { delivery: "sent"; messageSequence: number | null }
  | { delivery: "queued"; queuedMessage: QueuedMessage }
);
export type RetryReceipt = {
  ok: true;
  turnRequestId: string;
  attempt: number;
} & (
  | { delivery: "sent" }
  | {
      delivery: "queued";
      queuedMessageId: string;
      waitingOn: QueueWait;
      sendAt: number | null;
    }
);
type RetryInput = { turnRequestId?: string; sendAt?: number; reason?: string };
export const ThreadDelivery = defineService("threads/delivery", {
  defaults:
    local<
      (
        threadId: string,
        signal?: AbortSignal,
      ) => Promise<ExecutionDefaults | null>
    >(),
  send: local<(threadId: string, input: SendInput) => Promise<SendReceipt>>(),
  retry:
    local<(threadId: string, input?: RetryInput) => Promise<RetryReceipt>>(),
});
export type EditInput = TurnInput & {
  operationId: string;
  expectedRequestSequence?: number;
};
export const ThreadRewrites = defineService("threads/rewrites", {
  edit: local<
    (
      threadId: string,
      input: EditInput,
    ) => Promise<{ ok: true; operationId: string; requestSequence: number }>
  >(),
});
