import { z } from "zod";
import {
  threadBackgroundTasksResponseSchema,
  threadEnvironmentLinksResponseSchema,
  threadResponseSchema,
  operationResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadRestoration,
  ThreadEnvironments,
  ThreadBackgroundTasks,
  type ThreadEnvironmentLink,
  type BackgroundTask,
} from "@get-bb/plugin/thread-work";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, builtinRead } from "./builtin-service-sources.js";

const id = z.string().min(1);
const target = z.tuple([id]);
const pair = z.tuple([id, id]);
const items: z.ZodType<{ backgroundTasks: BackgroundTask[] }> =
  threadBackgroundTasksResponseSchema;
const links: z.ZodType<{ environments: ThreadEnvironmentLink[] }> =
  threadEnvironmentLinksResponseSchema;
type Threads = PluginBbSdk["threads"];
export function builtinThreadWork(api: (caller: ServiceCaller) => Threads) {
  const read = builtinRead(api);
  function link(method: "attach" | "detach") {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const [threadId, environmentId] = pair.parse(args);
      return links.parse(
        await api(caller).experimental_environments[method]({
          threadId,
          environmentId,
        }),
      );
    };
  }
  return [
    builtinSource(describeService(ThreadBackgroundTasks), {
      list: read(
        target,
        (threads, [threadId], signal) =>
          threads.experimental_backgroundTasks.list({ threadId, signal }),
        items,
      ),
      async stop(caller, ...args) {
        const [threadId, itemId] = pair.parse(args);
        return operationResponseSchema.parse(
          await api(caller).experimental_backgroundTasks.stop({
            threadId,
            itemId,
          }),
        );
      },
    }),
    builtinSource(describeService(ThreadEnvironments), {
      list: read(
        target,
        (threads, [threadId], signal) =>
          threads.experimental_environments.list({ threadId, signal }),
        links,
      ),
      attach: link("attach"),
      detach: link("detach"),
    }),
    builtinSource(describeService(ThreadRestoration), {
      async restoreEnvironment(caller, ...args) {
        const [threadId] = target.parse(args);
        return threadResponseSchema.parse(
          await api(caller).restoreEnvironment({ threadId }),
        );
      },
    }),
  ];
}
