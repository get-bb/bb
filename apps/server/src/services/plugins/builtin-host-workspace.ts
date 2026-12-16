import { z } from "zod";
import { hostSchema } from "@bb/domain";
import {
  hostPathsExistRequestSchema,
  hostDirectoryListingSchema,
  hostDirectoryQuerySchema,
  hostDiscoveredReposResponseSchema,
  hostCloneDefaultPathResponseSchema,
  updateHostRequestSchema,
  hostPickFolderRequestSchema,
} from "@bb/server-contract";
import { hostDaemonOnlineRpcResultSchemaByType as results } from "@bb/host-daemon-contract";
import { describeService } from "@get-bb/plugin";
import {
  HostLabels,
  HostWorkspace,
  HostPicker,
  type DirectoryListing,
  type RecentRepo,
} from "@get-bb/plugin/hosts";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";
const id = z.string().min(1);
const update = z.tuple([id, updateHostRequestSchema]);
const listing: z.ZodType<DirectoryListing> = hostDirectoryListingSchema;
const repos: z.ZodType<{
  repos: RecentRepo[];
  truncated: boolean;
  unreadableCount: number;
}> = hostDiscoveredReposResponseSchema;
type Hosts = PluginBbSdk["hosts"];
export function builtinHostWorkspace(api: (caller: ServiceCaller) => Hosts) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(HostWorkspace), {
      directory: read(
        z.tuple([id, hostDirectoryQuerySchema.strict().optional()]),
        (sdk, [hostId, input], signal) =>
          sdk.directory({ hostId, ...input, signal }),
        listing,
      ),
      pathsExist: read(
        z.tuple([id, hostPathsExistRequestSchema.shape.paths]),
        (sdk, [hostId, paths], signal) =>
          sdk.pathsExist({ hostId, paths, signal }),
        results["host.paths_exist"],
      ),
      cloneDefaultPath: read(
        z.tuple([id, id]),
        (sdk, [hostId, projectId], signal) =>
          sdk.cloneDefaultPath({ hostId, projectId, signal }),
        hostCloneDefaultPathResponseSchema,
      ),
      discoverRepos: read(
        z.tuple([id]),
        (sdk, [hostId], signal) =>
          sdk.experimental_discoverRepos({ hostId, signal }),
        repos,
      ),
    }),
    builtinSource(describeService(HostPicker), {
      pickFolder: read(
        z.tuple([id, hostPickFolderRequestSchema]),
        (sdk, [hostId, input], signal) =>
          sdk.pickFolder({ hostId, ...input, signal }),
        results["host.pick_folder"],
      ),
    }),
    builtinSource(describeService(HostLabels), {
      async update(caller, ...args) {
        const [hostId, input] = update.parse(args);
        return hostSchema.parse(await api(caller).update({ hostId, ...input }));
      },
    }),
  ];
}
