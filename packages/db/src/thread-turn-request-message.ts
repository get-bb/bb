import type { CreateQueuedThreadMessageInput } from "./data/queued-thread-messages.js";

export type ThreadTurnRequestMessage = Omit<
  CreateQueuedThreadMessageInput,
  "recheckAt" | "sendAt" | "threadId" | "waitingOn"
>;
