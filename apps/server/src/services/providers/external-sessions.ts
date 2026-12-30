import { createHash } from "node:crypto";
import { z } from "zod";
import {
  appendStoredThreadEventInTransaction,
  appendStoredThreadEventsInTransaction,
  createPrivateProject,
  createThread,
  deleteThread,
  findServerProviderThread,
  getActiveStoredTurnId,
  getLastStoredProviderThreadId,
  getOwnerUserId,
  getProject,
  getThread,
  hasExternalSession,
  hasOtherPeople,
  reflectProviderArchive,
  setPrivate,
  storedProviderItemIds,
  updateThread,
  type AppendStoredThreadEventArgs,
} from "@bb/db";
import { threadScope, turnScope, type ThreadEventItem } from "@bb/domain";
import type {
  experimental_ExternalSessionHost as ExternalSessionHost,
  experimental_ExternalSessionEntry as ExternalSessionEntry,
} from "@get-bb/plugin-sdk";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import { ApiError } from "../../errors.js";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import {
  emitPluginThreadArchived,
  emitPluginThreadCreated,
  emitPluginThreadDeleted,
  emitPluginThreadUnarchived,
} from "../plugins/plugin-thread-events.js";

const key = z.string().min(1).max(1024);
const identity = z.object({ threadId: key, providerThreadId: key });
const time = z.number().int().nonnegative().max(8640000000000000);
const title = z.string().trim().min(1).max(512);
const bind = z.object({
  threadId: key.optional(),
  providerThreadId: key,
  projectId: key,
  createdAt: time,
  archived: z.boolean(),
  title,
});
const source = { id: key, createdAt: time };
const text = z.string().max(1_000_000);
const entry = z.discriminatedUnion("role", [
  z.object({
    ...source,
    role: z.literal("user"),
    text,
    author: z.string().max(512).optional(),
  }),
  z.object({ ...source, role: z.literal("assistant"), text }),
  z.object({
    ...source,
    role: z.literal("tool"),
    name: title,
    result: text,
    status: z.enum(["completed", "failed", "interrupted"]),
  }),
]);
const replay = identity.extend({ entries: z.array(entry).max(500) });
const reflection = identity.extend({
  archived: z.boolean(),
  title: title.optional(),
  previousTitle: title.optional(),
});

export function serverItemId(threadId: string, providerItemId: string) {
  return (
    "sp-" +
    createHash("sha256")
      .update(threadId + "\0" + providerItemId)
      .digest("hex")
      .slice(0, 24)
  );
}

function itemOf(id: string, record: ExternalSessionEntry): ThreadEventItem {
  switch (record.role) {
    case "user":
      return {
        id,
        type: "userMessage",
        external: true,
        content: [
          {
            type: "text",
            text: record.author
              ? record.author + " · " + record.text
              : record.text,
          },
        ],
      };
    case "assistant":
      return { id, type: "agentMessage", text: record.text };
    case "tool":
      return {
        id,
        type: "toolCall",
        tool: record.name,
        result: record.result,
        status: record.status,
      };
  }
}

export function externalBridge(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  thread: { id: string; environmentId: string | null; providerId: string },
) {
  if (thread.environmentId !== null || !hasExternalSession(deps.db, thread.id))
    return null;
  const bridge = deps.providerRegistry.get(thread.providerId)?.serverBridge;
  if (!bridge?.externalSessions)
    throw new ApiError(
      409,
      "invalid_request",
      "Reconnect this thread's provider before changing its external session.",
    );
  return bridge;
}

type Deps = LoggedPendingInteractionWorkSessionDeps;
export function requirePersonalSession(
  deps: Pick<Deps, "db">,
  userId?: string,
) {
  const owner = getOwnerUserId(deps.db);
  if (hasOtherPeople(deps.db) || (userId !== undefined && userId !== owner))
    throw new ApiError(
      403,
      "invalid_request",
      "Personal provider sessions require a single-owner bb.",
    );
  return owner;
}

export function externalSessionHost(
  deps: Deps,
  providerId: string,
  active: () => boolean,
  forget: (threadId: string) => void,
): ExternalSessionHost {
  const { db, hub } = deps;
  function authorized(userId?: string) {
    if (!active())
      throw new Error("This provider connection is no longer active");
    return requirePersonalSession(deps, userId);
  }
  function owned(input: z.infer<typeof identity>) {
    const owner = authorized();
    const thread = getThread(db, input.threadId);
    if (
      !thread ||
      thread.providerId !== providerId ||
      thread.environmentId !== null ||
      thread.deletedAt !== null ||
      thread.createdByUserId !== owner ||
      !hasExternalSession(db, input.threadId) ||
      getLastStoredProviderThreadId(db, input.threadId) !==
        input.providerThreadId
    )
      throw new Error("Provider session does not belong to this thread");
    return thread;
  }
  return {
    assertOwner(userId) {
      authorized(userId);
    },
    project(input) {
      authorized();
      if (input.projectId === undefined)
        return createPrivateProject(db, hub, title.parse(input.name)).id;
      const project = getProject(db, key.parse(input.projectId));
      if (!project || project.deletedAt !== null || !project.isPrivate)
        throw new Error("The import project is missing or no longer private");
      return project.id;
    },
    bind(input) {
      const owner = authorized();
      const value = bind.parse(input);
      const { projectId, providerThreadId } = value;
      const existing = findServerProviderThread(
        db,
        providerId,
        providerThreadId,
      );
      if (existing !== null) {
        if (value.threadId !== undefined && value.threadId !== existing)
          throw new Error("Session already bound to another thread");
        return owned({ threadId: existing, providerThreadId }).id;
      }
      const project = getProject(db, projectId);
      if (!project || project.deletedAt !== null)
        throw new Error("Missing session project");
      const notices = new NotificationBuffer();
      const bound = db.transaction(
        (tx) => {
          const thread = value.threadId
            ? getThread(tx, value.threadId)
            : createThread(db, notices, {
                projectId,
                providerId,
                createdByUserId: owner,
                title: value.title,
                status: "idle",
                parentNotifications: "off",
                external: {
                  createdAt: Math.min(value.createdAt, Date.now()),
                  archived: value.archived,
                },
              });
          if (
            !thread ||
            thread.createdByUserId !== owner ||
            thread.providerId !== providerId ||
            thread.projectId !== projectId ||
            thread.environmentId !== null ||
            thread.lifecycleOwnerThreadId !== null ||
            thread.deletedAt !== null ||
            (value.threadId &&
              (thread.status !== "pending" ||
                getLastStoredProviderThreadId(tx, thread.id) !== null))
          )
            throw new Error("Not a new draft of this provider");
          if (!thread.isPrivate)
            setPrivate(tx, { level: "thread", id: thread.id, isPrivate: true });
          appendStoredThreadEventInTransaction(tx, {
            type: "thread/identity",
            scope: threadScope(),
            providerThreadId,
            threadId: thread.id,
            data: { providerThreadId, external: true },
          });
          return thread;
        },
        { behavior: "immediate" },
      );
      notices.flushInto(hub);
      if (value.threadId === undefined) emitPluginThreadCreated(bound);
      return bound.id;
    },
    replay(input) {
      const { threadId, providerThreadId, entries } = replay.parse(input);
      owned({ threadId, providerThreadId });
      const rows = entries
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((record) => ({ record, id: serverItemId(threadId, record.id) }));
      const sequences = db.transaction(
        (tx) => {
          const known = storedProviderItemIds(
            tx,
            threadId,
            rows.map((r) => r.id),
          );
          const batch: AppendStoredThreadEventArgs[] = [];
          const live = getActiveStoredTurnId(tx, threadId);
          let turnId = live;
          let lastTime = 0;
          const finish = () => {
            if (turnId && !live)
              batch.push({
                type: "turn/completed",
                threadId,
                providerThreadId,
                createdAt: lastTime,
                scope: turnScope(turnId),
                data: { providerThreadId, status: "completed" },
              });
          };
          for (const { record, id } of rows) {
            if (known.has(id)) continue;
            known.add(id);
            if (!turnId || (!live && record.role === "user")) {
              finish();
              turnId = "history-" + id;
              batch.push({
                type: "turn/started",
                threadId,
                providerThreadId,
                createdAt: record.createdAt,
                scope: turnScope(turnId),
                data: { providerThreadId },
              });
            }
            lastTime = record.createdAt;
            batch.push({
              type: "item/completed",
              threadId,
              providerThreadId,
              createdAt: lastTime,
              scope: turnScope(turnId),
              data: { providerThreadId, item: itemOf(id, record) },
            });
          }
          finish();
          return {
            count: batch.filter((e) => e.type === "item/completed").length,
            seq: appendStoredThreadEventsInTransaction(tx, batch),
          };
        },
        { behavior: "immediate" },
      );
      const last = sequences.seq.at(-1);
      if (last !== undefined)
        hub.notifyThread(threadId, ["events-appended"], {
          eventTypes: ["item/completed"],
          timelineSequence: last,
        });
      return sequences.count;
    },
    reflect(input) {
      const value = reflection.parse(input);
      const thread = owned(value);
      if (
        value.title &&
        value.title !== thread.title &&
        thread.title === value.previousTitle
      )
        updateThread(db, hub, thread.id, { title: value.title });
      if (value.archived === (thread.archivedAt !== null)) return;
      const changed = reflectProviderArchive(
        db,
        hub,
        thread.id,
        value.archived,
      );
      if (changed) {
        if (value.archived) emitPluginThreadArchived(changed);
        else emitPluginThreadUnarchived(changed);
      }
    },
    revoke(input) {
      const thread = owned(identity.parse(input));
      forget(thread.id);
      deps.pendingInteractions.interruptPendingInteractionsForThreadIds({
        threadIds: [thread.id],
        reason: "Provider access revoked",
      });
      if (!deleteThread(db, hub, thread.id))
        throw new Error("Unable to remove revoked session");
      emitPluginThreadDeleted(thread);
    },
  };
}
