import { getThread } from "@bb/db";
import type { PromptInput, QueuedMessageSystemNotice } from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { attemptDispatch } from "./dispatch-attempt.js";

/** Without a queue, a notice goes at once or not at all. */
export async function sendNoticeWithoutQueue(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    input: PromptInput[];
    notice: QueuedMessageSystemNotice;
    threadId: string;
  },
): Promise<boolean> {
  const thread = getThread(deps.db, args.threadId);
  if (!thread || thread.archivedAt !== null || thread.deletedAt !== null)
    return false;
  try {
    await attemptDispatch(deps, {
      thread,
      payload: { input: args.input, mode: "steer-if-supported" },
      source: { kind: "inline" },
      queuePayload: { kind: "inline" },
      pluginSubmission: null,
      systemNotice: args.notice,
      origin: null,
      originPluginId: null,
      senderUserId: null,
      startedOnBehalfOf: null,
      trigger: "auto-dispatch",
    });
    return true;
  } catch (error) {
    deps.logger.warn(
      {
        notice: args.notice.kind,
        threadId: thread.id,
        ...runtimeErrorLogFields(deps.config, error),
      },
      "A notice was not sent, because the message queue is off",
    );
    return false;
  }
}
