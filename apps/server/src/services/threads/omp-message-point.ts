import { createHash } from "node:crypto";
import { basename } from "node:path";
import {
  classifyStoredProviderThreadClaim,
  getStoredProviderSession,
  hasRootStoredTurnStarted,
  getStoredItemTreeSequenceRange,
  listStoredEventRowsInSequenceRange,
  listStoredItemLifecycleRowsByItems,
  listStoredTurnCompletedRowsByTurnIds,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  type DbQueryConnection,
} from "@bb/db";
import {
  flattenPromptInputGroups,
  type OmpMessageCheckpoint,
  type PromptInput,
  type Thread,
  type TurnRequestEventData,
} from "@bb/domain";
import { ApiError } from "../../errors.js";
import { parseStoredEvent } from "./thread-data.js";
import { parseStoredTurnRequestEvent } from "./thread-events.js";

function unavailable(): never {
  throw new ApiError(
    409,
    "invalid_request",
    "Select a saved OMP message in this thread's own session",
  );
}

function ompPromptText(input: PromptInput[], onDisk: boolean): string {
  return input
    .flatMap((part) => {
      switch (part.type) {
        case "text":
          return [part.text];
        case "localFile":
          return [part.name ?? basename(part.path)];
        case "image":
          return [`[image attachment: ${part.url}]`];
        case "localImage":
          return onDisk ? [`[image attachment on disk: ${part.path}]`] : [];
      }
    })
    .join("\n\n")
    .trim();
}

function contentAnchor(text: string, images = 0) {
  return {
    length: text.length,
    digest: createHash("sha256").update(text).digest("hex"),
    images,
  };
}

function inputAnchor(
  input: PromptInput[],
  prefix: PromptInput[] | undefined,
  onDisk: boolean,
) {
  const text = ompPromptText(input, onDisk);
  const images = onDisk
    ? 0
    : input.filter((part) => part.type === "localImage").length;
  const anchor = contentAnchor(text, images);
  if (!prefix) return anchor;
  const kept = ompPromptText(prefix, onDisk);
  if (!text.startsWith(kept)) unavailable();
  return {
    ...anchor,
    inputPrefix: {
      length: kept.length,
      images: images
        ? prefix.filter((part) => part.type === "localImage").length
        : 0,
    },
  };
}

export function ompMessagePoint(
  db: DbQueryConnection,
  thread: Thread,
  sequence: number,
  inputGroupIndex?: number,
) {
  const threadId = thread.id;
  const [row] = listStoredEventRowsInSequenceRange(db, {
    threadId,
    afterSequence: sequence - 1,
    throughSequence: sequence,
    limit: 1,
    maxInlineOutputChars: null,
  });
  if (
    !row ||
    row.parentToolCallId !== null ||
    (row.type !== "client/turn/requested" &&
      row.type !== "item/completed" &&
      row.type !== "item/started" &&
      row.type !== "item/agentMessage/delta")
  )
    unavailable();
  const request =
    row.type === "client/turn/requested"
      ? parseStoredTurnRequestEvent(row)
      : null;
  const accepted = request
    ? listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
        threadId,
        afterSequence: sequence,
        clientRequestIds: [request.requestId],
      })
    : [];
  if (request && accepted.length !== 1) unavailable();
  const turnId = request ? accepted[0]?.turnId : row.turnId;
  if (!turnId || !hasRootStoredTurnStarted(db, { threadId, turnId }))
    unavailable();
  const completion = listStoredTurnCompletedRowsByTurnIds(db, {
    threadId,
    turnIds: [turnId],
  }).at(-1);
  let providerThreadId =
    completion?.providerThreadId ??
    accepted[0]?.providerThreadId ??
    row.providerThreadId;
  if (providerThreadId == null) {
    const current = getStoredProviderSession(db, threadId);
    if (current.kind !== "owned") unavailable();
    providerThreadId = current.providerThreadId;
  }
  const claim = classifyStoredProviderThreadClaim(db, {
    threadId,
    providerThreadId,
  });
  if (claim !== "owned") unavailable();
  let partialRequest: { id: string; data: TurnRequestEventData } | undefined;
  if (inputGroupIndex !== undefined) {
    if (!request?.inputGroups?.[inputGroupIndex]) unavailable();
    if (inputGroupIndex < request.inputGroups.length - 1) {
      const inputGroups = request.inputGroups.slice(0, inputGroupIndex + 1);
      const input = flattenPromptInputGroups(inputGroups);
      partialRequest = { id: row.id, data: { ...request, inputGroups, input } };
    }
  }
  let checkpoint: OmpMessageCheckpoint;
  let first = sequence;
  let end = sequence;
  let itemId: string | null = null;
  if (request) {
    const prefix = partialRequest?.data.input;
    const anchor = inputAnchor(request.input, prefix, false);
    checkpoint = {
      action: "through",
      role: "user",
      createdAt: row.createdAt,
      ...anchor,
      ...(anchor.images
        ? { onDisk: inputAnchor(request.input, prefix, true) }
        : {}),
    };
    end = accepted[0]!.sequence;
  } else {
    if (!row.itemId) unavailable();
    const lifecycle = listStoredItemLifecycleRowsByItems(db, {
      threadId,
      items: [{ scopeKind: "turn", turnId, itemId: row.itemId }],
      maxInlineOutputChars: null,
    });
    const completed = lifecycle.at(-1);
    if (!completed || completed.type !== "item/completed") unavailable();
    const event = parseStoredEvent(completed);
    if (
      event.type !== "item/completed" ||
      event.item.type !== "agentMessage" ||
      event.item.parentToolCallId
    )
      unavailable();
    first = lifecycle[0]!.sequence;
    if (first === completed.sequence) {
      first =
        getStoredItemTreeSequenceRange(db, {
          threadId,
          turnId,
          itemId: row.itemId,
        })?.first ?? first;
    }
    end = completed.sequence;
    itemId = event.item.id;
    const text = event.item.text.trim();
    if (!text) unavailable();
    checkpoint = {
      action: "through",
      role: "assistant",
      createdAt: completed.createdAt,
      ...contentAnchor(text),
    };
  }
  return {
    turnId,
    providerThreadId,
    checkpoint,
    partialRequest,
    first,
    end,
    itemId,
    request,
    completed: completion !== undefined,
  };
}
