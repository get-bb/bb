import {
  rootConnectionOf,
  type DbConnection,
  type DbQueryConnection,
} from "@bb/db";
import type { ResolvedThreadExecutionOptions } from "@bb/domain";
import type { Client } from "@get-bb/plugin";
import type {
  MessageDelivery as DeliveryContract,
  MessageQueue as QueueContract,
  QueuedExecution,
} from "@get-bb/plugin/bb-only";
import { ApiError } from "../../errors.js";
import {
  createServiceLink,
  type ServiceLink,
} from "../plugins/service-link.js";

export type MessageQueueApi = Client<typeof QueueContract>;
export type MessageDeliveryApi = Client<typeof DeliveryContract>;

export interface MessageQueue extends ServiceLink<MessageQueueApi> {
  readonly delivery: MessageDeliveryApi;
  deliverWith(delivery: MessageDeliveryApi): void;
}

const OFF =
  "Messages can't wait in a queue right now. Turn on the Threads plugin, or send again once the thread is idle.";

const queues = new WeakMap<DbConnection, MessageQueue>();

export function createMessageQueue(db: DbConnection): MessageQueue {
  const link = createServiceLink<MessageQueueApi>(OFF);
  let delivery: MessageDeliveryApi | undefined;
  const queue: MessageQueue = {
    ...link,
    get delivery() {
      if (delivery === undefined)
        throw new Error("bb cannot send messages before it has started");
      return delivery;
    },
    deliverWith: (next) => {
      delivery = next;
    },
  };
  queues.set(db, queue);
  return queue;
}

export function shareMessageQueue(from: DbConnection, to: DbConnection): void {
  const queue = queues.get(from);
  if (queue) queues.set(to, queue);
}

export function queueOf(db: DbQueryConnection): MessageQueueApi | undefined {
  const root = rootConnectionOf(db);
  return root && queues.get(root)?.current();
}

/** The options of a turn that a queued message keeps. */
export const queuedExecution = ({
  model,
  reasoningLevel,
  permissionMode,
  serviceTier,
}: ResolvedThreadExecutionOptions): QueuedExecution => ({
  model,
  reasoningLevel,
  permissionMode,
  serviceTier,
});

const recovering = new WeakMap<DbConnection, Promise<void>>();

/** Resolves once bb knows whether there is a queue. bb starts plugins after its own recovery, so recovery cannot wait for this. */
export async function queueReady(db: DbQueryConnection): Promise<void> {
  const root = rootConnectionOf(db);
  await (root && queues.get(root)?.ready());
}

/** Resolves once what a restart cut off is settled too. */
export async function queueStarted(db: DbConnection): Promise<void> {
  await queueReady(db);
  await recovering.get(db);
}

/** Work that posts notices, for before any message goes out. */
export function recoverOnceQueueStarts(
  db: DbConnection,
  work: () => Promise<void>,
): void {
  const ready = queues.get(db)?.ready() ?? Promise.resolve();
  recovering.set(db, ready.then(work));
}

export function requireQueue(db: DbQueryConnection): MessageQueueApi {
  const queue = queueOf(db);
  if (queue === undefined) throw new ApiError(501, "not_configured", OFF);
  return queue;
}
