import { z } from "zod";
import {
  THREAD_LIST_MAX_IDS,
  projectWithThreadsResponseSchema,
  resolveThreadMentionsRequestSchema,
  resolveThreadMentionsResponseSchema,
  sidebarBootstrapResponseSchema,
  sidebarThreadPageQuerySchema,
  sidebarThreadPageResponseSchema,
  threadResponseSchema,
  threadListResponseSchema,
  threadCountQuerySchema,
  threadCountResponseSchema,
  threadRunningResponseSchema,
  threadSearchQuerySchema,
  threadSearchResponseSchema,
  reorderPinnedThreadRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadDirectory,
  ThreadMarkers,
  ThreadSearch,
  type ThreadDetail,
  type ThreadListEntry,
  type ProjectWithThreads,
  type Sidebar,
} from "@get-bb/plugin/thread-directory";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const optionalId = id.optional();
const flag = z.boolean().optional();
const limit = z.number().int().positive();
const list = z.strictObject({
  limit,
  offset: z.number().int().nonnegative().optional(),
  projectId: optionalId,
  environmentId: optionalId,
  hostId: optionalId,
  parentThreadId: optionalId,
  sectionId: optionalId,
  sourceThreadId: optionalId,
  archived: flag,
  unsectioned: flag,
  hasParent: flag,
  includeHidden: flag,
  originKind: z.literal("fork").optional(),
  originPluginId: optionalId,
  threadIds: z
    .array(id.refine((value) => !value.includes(",")))
    .max(THREAD_LIST_MAX_IDS)
    .optional(),
});
const count = threadCountQuerySchema
  .strict()
  .extend({ includeArchived: flag, includeHidden: flag });
const bootstrap = z.strictObject({
  view: z.literal("compact"),
  attention: z.literal("ids").optional(),
  limit: limit.optional(),
});
const page = z.strictObject({
  cursor: sidebarThreadPageQuerySchema.shape.cursor,
  limit: limit.optional(),
  sectionId: optionalId,
  unsectioned: flag,
});
const search = z.strictObject({
  query: threadSearchQuerySchema.shape.query,
  limitPerGroup: limit.optional(),
});
const thread: z.ZodType<ThreadDetail> = threadResponseSchema;
const threads: z.ZodType<ThreadListEntry[]> = threadListResponseSchema;
const projects: z.ZodType<ProjectWithThreads[]> =
  projectWithThreadsResponseSchema.array();
const sidebar: z.ZodType<Sidebar> = sidebarBootstrapResponseSchema;
type Api = Pick<PluginBbSdk, "threads" | "projects">;
export function builtinThreadDirectory(api: (caller: ServiceCaller) => Api) {
  function query<I, O>(
    schema: z.ZodType<I>,
    get: (client: Api, input: I, signal: AbortSignal) => Promise<unknown>,
    output: z.ZodType<O>,
  ) {
    const tuple = z.tuple([schema]);
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const signal = takeReadSignal(caller, args, 1);
      const [input] = tuple.parse(args);
      const result = await get(api(caller), input, signal);
      signal.throwIfAborted();
      return output.parse(result);
    };
  }
  function marker(action: "markRead" | "markUnread" | "pin" | "unpin") {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const [threadId] = z.tuple([id]).parse(args);
      return thread.parse(await api(caller).threads[action]({ threadId }));
    };
  }
  return [
    builtinSource(describeService(ThreadDirectory), {
      get: query(
        id,
        ({ threads }, threadId, signal) => threads.get({ threadId, signal }),
        thread,
      ),
      list: query(
        list,
        ({ threads }, input, signal) => threads.list({ ...input, signal }),
        threads,
      ),
      async running(caller, ...args) {
        const signal = takeReadSignal(caller, args, 0);
        z.tuple([]).parse(args);
        const entries = await api(caller).threads.listRunning({ signal });
        signal.throwIfAborted();
        return threadRunningResponseSchema.parse(entries);
      },
      count: query(
        count,
        ({ threads }, input, signal) => threads.count({ ...input, signal }),
        threadCountResponseSchema,
      ),
      projects: query(
        z.strictObject({ includePersonal: flag }),
        ({ projects }, input, signal) =>
          projects.list({ ...input, include: "threads", signal }),
        projects,
      ),
      sidebar: query(
        bootstrap.optional(),
        ({ projects }, input, signal) =>
          projects.sidebarBootstrap({ ...input, signal }),
        sidebar,
      ),
      page: query(
        page,
        ({ threads }, input, signal) =>
          threads.sidebarPage({ ...input, signal }),
        sidebarThreadPageResponseSchema,
      ),
      mentions: query(
        resolveThreadMentionsRequestSchema.shape.threadIds,
        ({ threads }, threadIds, signal) =>
          threads.resolveMentions({ threadIds, signal }),
        resolveThreadMentionsResponseSchema,
      ),
    }),
    builtinSource(describeService(ThreadSearch), {
      search: query(
        search,
        ({ threads }, input, signal) => threads.search({ ...input, signal }),
        threadSearchResponseSchema,
      ),
    }),
    builtinSource(describeService(ThreadMarkers), {
      markRead: marker("markRead"),
      markUnread: marker("markUnread"),
      pin: marker("pin"),
      unpin: marker("unpin"),
      async reorderPinned(caller, ...args) {
        const [threadId, position] = z
          .tuple([id, reorderPinnedThreadRequestSchema.strict()])
          .parse(args);
        return threads.parse(
          await api(caller).threads.reorderPinned({ threadId, ...position }),
        );
      },
    }),
  ];
}
