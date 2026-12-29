export const threadTurnRequestKindValues = [
  "thread-start",
  "new-turn",
  "steer",
] as const;
export type ThreadTurnRequestKind =
  (typeof threadTurnRequestKindValues)[number];

export const threadTurnRequestPhaseValues = [
  "sent",
  "accepted",
  "unread",
  "unconfirmed",
] as const;
export type ThreadTurnRequestPhase =
  (typeof threadTurnRequestPhaseValues)[number];

export const heldTurnCompletionStatusValues = [
  "completed",
  "failed",
  "interrupted",
] as const;
export type HeldTurnCompletionStatus =
  (typeof heldTurnCompletionStatusValues)[number];

export const TURN_REQUEST_RETURNED_TO_QUEUE_REASON = "returned_to_queue";
