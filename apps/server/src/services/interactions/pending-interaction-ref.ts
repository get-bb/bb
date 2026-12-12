import {
  getOldestPendingInteractionForThread,
  getOldestTurnBoundPendingInteractionForThread,
  type DbConnection,
} from "@bb/db";
import {
  isApprovalPendingInteractionPayload,
  isPluginExtensionInteractionRequestPayload,
  isUserQuestionPendingInteractionPayload,
  type PendingInteraction,
} from "@bb/domain";
import type {
  ThreadPendingInteractionKind,
  ThreadPendingInteractionRef,
} from "@bb/server-contract";
import { toPendingInteraction } from "./pending-interaction-serialization.js";

export function threadPendingInteractionKind(
  interaction: PendingInteraction,
): ThreadPendingInteractionKind {
  const { payload } = interaction;
  if (isUserQuestionPendingInteractionPayload(payload)) return "user_question";
  if (isApprovalPendingInteractionPayload(payload)) return "approval";
  if (isPluginExtensionInteractionRequestPayload(payload)) {
    return "plugin_request";
  }
  return "plugin";
}

function toThreadPendingInteractionRef(
  interaction: PendingInteraction,
): ThreadPendingInteractionRef {
  return {
    id: interaction.id,
    kind: threadPendingInteractionKind(interaction),
  };
}

export function getThreadPendingInteractionRef(
  db: DbConnection,
  threadId: string,
): ThreadPendingInteractionRef | null {
  const row = getOldestPendingInteractionForThread(db, threadId);
  return row === null
    ? null
    : toThreadPendingInteractionRef(toPendingInteraction(row));
}

export function getThreadTurnBlockingInteractionRef(
  db: DbConnection,
  threadId: string,
): ThreadPendingInteractionRef | null {
  const row = getOldestTurnBoundPendingInteractionForThread(db, threadId);
  return row === null
    ? null
    : toThreadPendingInteractionRef(toPendingInteraction(row));
}
