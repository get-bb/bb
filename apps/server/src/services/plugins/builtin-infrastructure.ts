import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";
import { describeService } from "@get-bb/plugin";
import { ServerUrls } from "@get-bb/plugin/server";
import { StorageFiles } from "@get-bb/plugin/storage";
import { builtinSource } from "./builtin-service-sources.js";

const empty = z.tuple([]);
export type Infrastructure = {
  storage: Pick<BbPluginApi["storage"], "experimental_directory">;
  server: Pick<
    BbPluginApi["server"],
    "experimental_appUrl" | "loopbackBaseUrl"
  >;
};
export function builtinInfrastructure(
  active: (caller: ServiceCaller) => Infrastructure,
) {
  return [
    builtinSource(describeService(StorageFiles), {
      directory(caller, ...args) {
        empty.parse(args);
        return active(caller).storage.experimental_directory();
      },
    }),
    builtinSource(describeService(ServerUrls), {
      app(caller, ...args) {
        empty.parse(args);
        return active(caller).server.experimental_appUrl;
      },
      loopback(caller, ...args) {
        empty.parse(args);
        return active(caller).server.loopbackBaseUrl;
      },
    }),
  ];
}
