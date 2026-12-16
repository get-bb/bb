import { z } from "zod";
import {
  threadOpenRequestSchema,
  threadOpenResponseSchema,
  threadPaneActionRequestSchema,
  threadPaneActionResponseSchema,
  threadStorageFilesQuerySchema,
  threadStorageFileListResponseSchema,
  threadStorageLocationResponseSchema,
  threadStoragePathListResponseSchema,
  threadTabsResponseSchema,
  updateThreadTabsRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadNavigation,
  ThreadStorage,
  ThreadTabs,
  type TabState,
} from "@get-bb/plugin/thread-panels";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, builtinRead } from "./builtin-service-sources.js";

const id = z.string().min(1);
const target = z.tuple([id]);
const open = z.tuple([id, threadOpenRequestSchema]);
const pane = z.tuple([id, threadPaneActionRequestSchema.shape.action]);
const update = z.tuple([id, updateThreadTabsRequestSchema]);
const tabs: z.ZodType<TabState> = threadTabsResponseSchema;
const filter = z.strictObject({
  query: threadStorageFilesQuerySchema.shape.query,
  limit: z.number().int().positive().optional(),
});
const files = z.tuple([id, filter]);
const paths = z.tuple([
  id,
  filter.extend({ includeFiles: z.boolean(), includeDirectories: z.boolean() }),
]);
type Threads = PluginBbSdk["threads"];
export function builtinThreadPanels(api: (caller: ServiceCaller) => Threads) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ThreadNavigation), {
      async open(caller, ...args) {
        const [threadId, input] = open.parse(args);
        return threadOpenResponseSchema.parse(
          await api(caller).open({ threadId, ...input }),
        );
      },
      async pane(caller, ...args) {
        const [threadId, action] = pane.parse(args);
        return threadPaneActionResponseSchema.parse(
          await api(caller).paneAction({ threadId, action }),
        );
      },
    }),
    builtinSource(describeService(ThreadTabs), {
      get: read(
        target,
        (threads, [threadId], signal) => threads.tabs.get({ threadId, signal }),
        tabs,
      ),
      async update(caller, ...args) {
        const [threadId, input] = update.parse(args);
        return tabs.parse(
          await api(caller).tabs.update({ threadId, ...input }),
        );
      },
    }),
    builtinSource(describeService(ThreadStorage), {
      location: read(
        target,
        (threads, [threadId], signal) =>
          threads.storageLocation({ threadId, signal }),
        threadStorageLocationResponseSchema,
      ),
      files: read(
        files,
        (threads, [threadId, input], signal) =>
          threads.storageFiles({ threadId, ...input, signal }),
        threadStorageFileListResponseSchema,
      ),
      paths: read(
        paths,
        (threads, [threadId, input], signal) =>
          threads.storagePaths({ threadId, ...input, signal }),
        threadStoragePathListResponseSchema,
      ),
    }),
  ];
}
