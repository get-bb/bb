import type { CreateQueuedThreadMessageInput } from "./data/queued-thread-messages.js";

export type ThreadTurnRequestMessage = Omit<
  CreateQueuedThreadMessageInput,
  "coalesce" | "recheckAt" | "sendAt" | "threadId" | "waitingOn"
>;
