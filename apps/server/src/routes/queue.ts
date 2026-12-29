import type { Hono } from "hono";
import { getThread } from "@bb/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import { ApiError } from "../errors.js";
import type { AppDeps } from "../types.js";
import { viewDeps } from "../services/access/access-check.js";
import { queueOf, queueReady } from "../services/threads/message-queue.js";

/**
 * The cross-thread queue list.
 *
 * A thread's own rows are served by `GET /threads/:id/queued-messages`, which
 * is also where every per-row operation lives. This route exists for the one
 * question that list cannot answer: "what is queued right now, anywhere" — a
 * workspace-wide pending view, a limiter plugin's bookkeeping, or a plugin
 * recovering the rows it is holding after a restart. It replaced `GET /holds`,
 * which existed for exactly the same reason.
 */
export function registerQueueRoutes(app: Hono, deps: AppDeps): void {
  const { get } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  get(publicApiRoutes.queue.list, async (context, query) => {
    await queueReady(deps.db);
    const messages =
      queueOf(deps.db)?.list({
        ...(query.threadId !== undefined ? { threadId: query.threadId } : {}),
        ...(query.waitHolder !== undefined
          ? { waitHolder: query.waitHolder }
          : {}),
      }) ?? [];
    const { db } = viewDeps(context, deps);
    if (db === deps.db) return context.json(messages);
    const visible = new Map<string, boolean>();
    return context.json(
      messages.filter(({ threadId }) => {
        const seen = visible.get(threadId) ?? getThread(db, threadId) !== null;
        visible.set(threadId, seen);
        return seen;
      }),
    );
  });
}
