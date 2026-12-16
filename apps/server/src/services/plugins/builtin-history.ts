import { z } from "zod";
import {
  promptHistoryResponseSchema,
  promptHistoryListResponseSchema,
  threadSectionSchema,
  threadSectionMutationResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  RecentPrompts,
  PromptHistory,
  ThreadSections,
  type HistoryEntry,
  type HistoryPage,
  type ThreadSection,
} from "@get-bb/plugin/history";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const limit = z.number().int().positive().optional();
const recent = z.tuple([id, z.strictObject({ limit }).optional()]);
const page = z.tuple([
  z.strictObject({ limit, cursor: id.optional() }).optional(),
]);
type Api = Pick<
  PluginBbSdk,
  "projects" | "threads" | "threadSections" | "experimental_promptHistory"
>;
export function builtinHistory(api: (caller: ServiceCaller) => Api) {
  function prompts(scope: "thread" | "project") {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const signal = takeReadSignal(caller, args, 2);
      const [key, options] = recent.parse(args);
      const request = { signal, ...options };
      const client = api(caller);
      const entries =
        scope === "thread"
          ? await client.threads.promptHistory({ threadId: key, ...request })
          : await client.projects.promptHistory({ projectId: key, ...request });
      signal.throwIfAborted();
      return promptHistoryResponseSchema.parse(
        entries,
      ) satisfies HistoryEntry[];
    };
  }
  return [
    builtinSource(describeService(RecentPrompts), {
      forThread: prompts("thread"),
      forProject: prompts("project"),
    }),
    builtinSource(describeService(PromptHistory), {
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [input] = page.parse(args);
        const result = await api(caller).experimental_promptHistory.list({
          ...input,
          signal,
        });
        signal.throwIfAborted();
        return promptHistoryListResponseSchema.parse(
          result,
        ) satisfies HistoryPage;
      },
    }),
    builtinSource(describeService(ThreadSections), {
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 0);
        z.tuple([]).parse(args);
        const sections = await api(caller).threadSections.list({ signal });
        signal.throwIfAborted();
        return threadSectionSchema
          .array()
          .parse(sections) satisfies ThreadSection[];
      },
      async create(caller, ...args) {
        const [name] = z.tuple([threadSectionSchema.shape.name]).parse(args);
        return threadSectionSchema.parse(
          await api(caller).threadSections.create({ name }),
        );
      },
      async rename(caller, ...args) {
        const [sectionId, name] = z
          .tuple([id, threadSectionSchema.shape.name])
          .parse(args);
        return threadSectionMutationResponseSchema.parse(
          await api(caller).threadSections.update({ id: sectionId, name }),
        );
      },
      async delete(caller, ...args) {
        const [sectionId] = z.tuple([id]).parse(args);
        return threadSectionMutationResponseSchema.parse(
          await api(caller).threadSections.delete({ id: sectionId }),
        );
      },
    }),
  ];
}
