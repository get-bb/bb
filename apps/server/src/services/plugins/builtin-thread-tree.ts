import { z } from "zod";
import { validatePluginMetadata } from "@bb/domain";
import {
  threadAncestorsListRequestSchema,
  threadAncestorsListResponseSchema,
  threadDescendantsListRequestSchema,
  threadDescendantsListResponseSchema,
  threadCascadeListRequestSchema,
  threadCascadeListResponseSchema,
  threadChildSummaryResponseSchema,
  pluginThreadMetadataListRequestSchema,
  pluginThreadMetadataListResponseSchema,
  updateThreadPluginMetadataRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import { ThreadTree, ThreadMetadata } from "@get-bb/plugin/thread-tree";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const single = z.tuple([id]);
const ancestors = z.tuple([threadAncestorsListRequestSchema.shape.threadIds]);
const descendants = z.tuple([
  threadDescendantsListRequestSchema.shape.threadIds,
  threadDescendantsListRequestSchema.omit({ threadIds: true }).optional(),
]);
const cascade = z.tuple([
  threadCascadeListRequestSchema.shape.threadIds,
  threadCascadeListRequestSchema.shape.action,
]);
const batch = z.tuple([pluginThreadMetadataListRequestSchema.shape.threadIds]);
const patch = z.tuple([
  id,
  z.strictObject({
    set: z.unknown().optional(),
    remove: z.array(z.string()).optional(),
  }),
]);

export function builtinThreadTree(
  api: (caller: ServiceCaller) => PluginBbSdk["threads"],
) {
  return [
    builtinSource(describeService(ThreadTree), {
      async ancestors(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [threadIds] = ancestors.parse(args);
        const rows = await api(caller).experimental_listAncestors({
          threadIds,
          signal,
        });
        signal.throwIfAborted();
        return threadAncestorsListResponseSchema.parse(rows);
      },
      async descendants(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [threadIds, input] = descendants.parse(args);
        const rows = await api(caller).experimental_listDescendants({
          threadIds,
          ...input,
          signal,
        });
        signal.throwIfAborted();
        return threadDescendantsListResponseSchema.parse(rows);
      },
      async cascade(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [threadIds, action] = cascade.parse(args);
        const rows = await api(caller).experimental_listCascade({
          threadIds,
          action,
          signal,
        });
        signal.throwIfAborted();
        return threadCascadeListResponseSchema.parse(rows);
      },
      async childSummary(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [threadId] = single.parse(args);
        const summary = await api(caller).childSummary({ threadId, signal });
        signal.throwIfAborted();
        return threadChildSummaryResponseSchema.parse(summary);
      },
    }),
    builtinSource(describeService(ThreadMetadata), {
      async get(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [threadId] = single.parse(args);
        const data = await api(caller).getPluginMetadata({ threadId, signal });
        signal.throwIfAborted();
        return validatePluginMetadata(data);
      },
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [threadIds] = batch.parse(args);
        const rows = await api(caller).experimental_listPluginMetadata({
          threadIds,
          signal,
        });
        signal.throwIfAborted();
        return pluginThreadMetadataListResponseSchema.parse(rows);
      },
      async patch(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [threadId, input] = patch.parse(args);
        const { set, remove } = updateThreadPluginMetadataRequestSchema.parse({
          pluginId: caller.pluginId,
          set:
            input.set === undefined
              ? undefined
              : validatePluginMetadata(input.set),
          remove: input.remove,
        });
        const data = await api(caller).updatePluginMetadata({
          threadId,
          set,
          remove,
          signal,
        });
        signal.throwIfAborted();
        return validatePluginMetadata(data);
      },
    }),
  ];
}
