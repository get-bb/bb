import {
  createThread,
  ensurePersonalProject,
  getThread,
  noopNotifier,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import pino from "pino";
import { expect, it } from "vitest";
import { runThreadLifecycleInTransaction } from "../../../src/services/threads/lifecycle/run.js";

it.each(["idle", "starting", "active", "stopping", "error"] as const)(
  "reads the thread row once when acknowledging a request in %s",
  (status) => {
    const queries: string[] = [];
    const db = createMigratedConnection({
      slowQueryThresholdMs: 0,
      slowQueryLogger: {
        info(fields) {
          queries.push(fields.sql);
        },
      },
    });
    try {
      const project = ensurePersonalProject(db);
      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        status,
      });
      queries.length = 0;
      const outcome = db.transaction((transaction) =>
        runThreadLifecycleInTransaction(
          {
            db: transaction,
            hub: noopNotifier,
            logger: pino({ enabled: false }),
          },
          thread.id,
          { type: "request.accepted", requestId: "creq_query_budget" },
        ),
      );
      const threadReads = queries.filter((query) =>
        /^select\b.*\bfrom "threads" where "threads"\."id" =/iu.test(query),
      );
      expect(outcome.refusal).toBeNull();
      expect(outcome.thread?.status).toBe(status);
      expect(getThread(db, thread.id)?.status).toBe(status);
      expect(threadReads).toHaveLength(1);
    } finally {
      db.$client.close();
    }
  },
);
