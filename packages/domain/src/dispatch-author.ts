import type { StartedOnBehalfOf } from "./started-on-behalf-of.js";
import type { ThreadTurnInitiator } from "./thread-events.js";

interface ResolveDispatchAuthorArgs {
  retrying: boolean;
  systemNotice: boolean;
  senderThreadId: string | null;
  startedOnBehalfOf: StartedOnBehalfOf | null;
}

export interface DispatchAuthor {
  initiator: ThreadTurnInitiator;
  senderThreadId: string | null;
}

export function resolveDispatchAuthor(
  args: ResolveDispatchAuthorArgs,
): DispatchAuthor {
  if (args.retrying || args.systemNotice) {
    return { initiator: "system", senderThreadId: null };
  }
  if (args.senderThreadId !== null) {
    return { initiator: "agent", senderThreadId: args.senderThreadId };
  }
  if (args.startedOnBehalfOf !== null) {
    return {
      initiator: args.startedOnBehalfOf.initiator,
      senderThreadId: args.startedOnBehalfOf.senderThreadId,
    };
  }
  return { initiator: "user", senderThreadId: null };
}
