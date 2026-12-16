import { z } from "zod";
import { validatePluginMetadata } from "@bb/domain";
import {
  createThreadRequestSchema,
  forkThreadRequestSchema,
  threadResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import { ThreadCreation } from "@get-bb/plugin/thread-creation";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const metadata = z.unknown().transform(validatePluginMetadata).optional();
const spawn = z.tuple([
  id,
  z
    .strictObject({
      ...createThreadRequestSchema.shape,
      pluginMetadata: metadata,
    })
    .omit({
      projectId: true,
      origin: true,
      originKind: true,
      originPluginId: true,
      sourceThreadId: true,
      sourceSeqEnd: true,
      startedOnBehalfOf: true,
    }),
]);
const fork = z.tuple([
  id,
  z
    .strictObject({
      ...forkThreadRequestSchema.shape,
      pluginMetadata: metadata,
    })
    .omit({ sourceThreadId: true, origin: true, originPluginId: true })
    .optional(),
]);
type Threads = PluginBbSdk["threads"];
export function builtinThreadCreation(api: (caller: ServiceCaller) => Threads) {
  return builtinSource(describeService(ThreadCreation), {
    async spawn(caller, ...args) {
      const [projectId, input] = spawn.parse(args);
      const request = createThreadRequestSchema.parse({
        ...input,
        projectId,
        origin: "plugin",
        originPluginId: caller.pluginId,
      });
      return threadResponseSchema.parse(await api(caller).spawn(request));
    },
    async fork(caller, ...args) {
      const [sourceThreadId, input] = fork.parse(args);
      const request = forkThreadRequestSchema.parse({
        ...input,
        sourceThreadId,
        origin: "plugin",
        originPluginId: caller.pluginId,
      });
      return threadResponseSchema.parse(await api(caller).fork(request));
    },
  });
}
