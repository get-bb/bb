import { z } from "zod";
import { threadTimelinePendingTodosSchema } from "@bb/domain";
import {
  systemAttentionResponseSchema,
  desktopQuitStatusSchema,
  threadResponseSchema,
  threadListResponseSchema,
  projectResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadOverview,
  WorkspaceActivity,
  type Overview,
} from "@get-bb/plugin/thread-directory";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";
const id = z.string().min(1).optional();
const query = z.tuple([id, z.strictObject({ projectId: id }).optional()]);
const summary: z.ZodType<Overview> = z.object({
  project: projectResponseSchema.nullable(),
  thread: threadResponseSchema
    .pick({
      id: true,
      title: true,
      projectId: true,
      environmentId: true,
      pinnedAt: true,
      parentThreadId: true,
      parentNotifications: true,
      status: true,
    })
    .nullable(),
  childThreads: threadListResponseSchema.nullable(),
  pendingTodos: threadTimelinePendingTodosSchema.nullable(),
});
type Api = Pick<PluginBbSdk, "status" | "system">;
export function builtinActivity(api: (caller: ServiceCaller) => Api) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ThreadOverview), {
      get: read(
        query,
        (sdk, [threadId, input], signal) =>
          sdk.status.get({ threadId, ...input, signal }),
        summary,
      ),
    }),
    builtinSource(describeService(WorkspaceActivity), {
      attention: read(
        z.tuple([]),
        (sdk, _, signal) => sdk.system.attention({ signal }),
        systemAttentionResponseSchema,
      ),
      quitPrompt: read(
        z.tuple([]),
        (sdk) => sdk.system.quitStatus(),
        desktopQuitStatusSchema,
      ),
    }),
  ];
}
