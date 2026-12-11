import type {
  ThreadMessagePresentation,
  ThreadTurnInitiator,
} from "@bb/domain";

interface CompactInputRowFields {
  initiator: ThreadTurnInitiator;
  presentation: ThreadMessagePresentation;
  senderThreadId: string | null;
}

export function isCompactInputRow(row: CompactInputRowFields): boolean {
  if (row.initiator === "agent") {
    return row.senderThreadId !== null;
  }
  return row.initiator === "user" && row.presentation === "notification";
}
