import { z } from "zod";
import { threadStatusSchema } from "@bb/domain";
import {
  operationResponseSchema,
  threadResponseSchema,
  deleteThreadRequestSchema,
  threadArchiveAllResponseSchema,
  updateThreadRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadTitles,
  ThreadEdits,
  ThreadArchive,
  ThreadDeletion,
  ThreadControls,
} from "@get-bb/plugin/thread-actions";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const target = z.tuple([id]);
const change = z.tuple([id, updateThreadRequestSchema.strict()]);
const remove = z.tuple([id, deleteThreadRequestSchema.strict()]);
const stopped = operationResponseSchema.extend({ status: threadStatusSchema });
type Threads = PluginBbSdk["threads"];
export function builtinThreadActions(api: (caller: ServiceCaller) => Threads) {
  function action<
    K extends
      | "experimental_regenerateTitle"
      | "archive"
      | "unarchive"
      | "stop"
      | "compact"
      | "clearContext"
      | "cancelPlan"
      | "clearGoal",
  >(name: K, output: z.ZodType<Awaited<ReturnType<Threads[K]>>>) {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const [threadId] = target.parse(args);
      return output.parse(await api(caller)[name]({ threadId }));
    };
  }
  return [
    builtinSource(describeService(ThreadTitles), {
      regenerate: action("experimental_regenerateTitle", threadResponseSchema),
    }),
    builtinSource(describeService(ThreadEdits), {
      async update(caller, ...args) {
        const [threadId, changes] = change.parse(args);
        return threadResponseSchema.parse(
          await api(caller).update({ threadId, ...changes }),
        );
      },
    }),
    builtinSource(describeService(ThreadArchive), {
      archive: action("archive", threadArchiveAllResponseSchema),
      unarchive: action("unarchive", operationResponseSchema),
    }),
    builtinSource(describeService(ThreadDeletion), {
      async delete(caller, ...args) {
        const [threadId, { childThreadsConfirmed }] = remove.parse(args);
        return operationResponseSchema.parse(
          await api(caller).delete({ threadId, childThreadsConfirmed }),
        );
      },
    }),
    builtinSource(describeService(ThreadControls), {
      stop: action("stop", stopped),
      compact: action("compact", operationResponseSchema),
      clearContext: action("clearContext", operationResponseSchema),
      cancelPlan: action("cancelPlan", operationResponseSchema),
      clearGoal: action("clearGoal", operationResponseSchema),
    }),
  ];
}
