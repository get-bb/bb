import { z } from "zod";
import { hostDaemonOnlineRpcResultSchemaByType as results } from "@bb/host-daemon-contract";
import {
  operationResponseSchema,
  createFilePreviewRequestSchema,
  hostFileListRequestSchema,
  hostFileReadRequestSchema,
  hostFileWriteRequestSchema,
  hostMkdirRequestSchema,
  hostMovePathRequestSchema,
  hostPathListRequestSchema,
  hostRemovePathRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  FileBrowser,
  FileEdits,
  FilePreviews,
  type FilePathEntry,
  type FileSnapshot,
  type FileWriteResult,
} from "@get-bb/plugin/workspace";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const preview = z.object({
  baseUrl: id,
  expiresAtMs: z.number().int().positive(),
});
function addressed<I extends { hostId?: string }>(
  schema: z.ZodType<I>,
  args: unknown[],
) {
  const [hostId, input] = z.tuple([id, schema]).parse(args);
  if (Object.hasOwn(input, "hostId"))
    throw Error("Pass hostId as the first argument only");
  return { ...input, hostId };
}
export function builtinFiles(
  api: (caller: ServiceCaller) => PluginBbSdk["files"],
) {
  function query<I extends { hostId?: string }, O>(
    schema: z.ZodType<I>,
    send: (
      client: PluginBbSdk["files"],
      input: I & { signal: AbortSignal },
    ) => Promise<O>,
    parse: (result: O) => unknown,
  ) {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const signal = takeReadSignal(caller, args, 2);
      const input = addressed(schema, args);
      const data = await send(api(caller), { ...input, signal });
      signal.throwIfAborted();
      return parse(data);
    };
  }
  return [
    builtinSource(describeService(FileBrowser), {
      read: query(
        hostFileReadRequestSchema,
        (files, input) => files.read(input),
        (data) => {
          const file = results["host.read_file"].parse(data);
          if ("notModified" in file) throw Error("Expected file content");
          return file satisfies FileSnapshot;
        },
      ),
      list: query(
        hostFileListRequestSchema,
        (files, input) => files.list(input),
        (data) => results["host.list_files"].parse(data),
      ),
      listPaths: query(
        hostPathListRequestSchema,
        (files, input) => files.listPaths(input),
        (data) =>
          results["host.list_paths"].parse(data) satisfies {
            paths: FilePathEntry[];
            truncated: boolean;
          },
      ),
    }),
    builtinSource(describeService(FileEdits), {
      async write(caller, ...args) {
        const input = addressed(hostFileWriteRequestSchema, args);
        return results["host.write_file"].parse(
          await api(caller).write(input),
        ) satisfies FileWriteResult;
      },
      async mkdir(caller, ...args) {
        const input = addressed(hostMkdirRequestSchema, args);
        return operationResponseSchema.parse(await api(caller).mkdir(input));
      },
      async move(caller, ...args) {
        const input = addressed(hostMovePathRequestSchema, args);
        return operationResponseSchema.parse(await api(caller).move(input));
      },
      async remove(caller, ...args) {
        const input = addressed(hostRemovePathRequestSchema, args);
        return operationResponseSchema.parse(await api(caller).remove(input));
      },
    }),
    builtinSource(describeService(FilePreviews), {
      create: query(
        createFilePreviewRequestSchema,
        (files, input) => files.createPreview(input),
        (data) => preview.parse(data),
      ),
    }),
  ];
}
