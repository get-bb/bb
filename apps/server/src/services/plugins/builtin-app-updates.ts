import { z } from "zod";
import {
  systemAppUpdateStatusSchema,
  systemAppUpdateApplyRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  AppUpdates,
  UpdateResults,
  UpdateSchedule,
  AppUpgrade,
  type UpdateInfo,
} from "@get-bb/plugin/releases";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";
const update: z.ZodType<UpdateInfo> = systemAppUpdateStatusSchema;
const request = z.tuple([
  z.strictObject({ force: z.boolean().optional() }).optional(),
]);
const confirm = z.tuple([systemAppUpdateApplyRequestSchema.strict()]);
const empty = z.tuple([]);
const settings = z.tuple([z.boolean()]);
const result = z.tuple([z.string().min(1)]);
type Api = PluginBbSdk["system"];
export function builtinAppUpdates(api: (caller: ServiceCaller) => Api) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(AppUpdates), {
      check: read(
        request,
        (sdk, [input], signal) => sdk.appUpdate({ ...input, signal }),
        update,
      ),
    }),
    builtinSource(describeService(UpdateResults), {
      async acknowledge(caller, ...args) {
        const [id] = result.parse(args);
        return update.parse(await api(caller).acknowledgeAppUpdate({ id }));
      },
    }),
    builtinSource(describeService(UpdateSchedule), {
      async schedule(caller, ...args) {
        empty.parse(args);
        return update.parse(await api(caller).experimental_scheduleAppUpdate());
      },
      async cancel(caller, ...args) {
        empty.parse(args);
        return update.parse(
          await api(caller).experimental_cancelScheduledAppUpdate(),
        );
      },
      async setAuto(caller, ...args) {
        const [enabled] = settings.parse(args);
        return update.parse(
          await api(caller).experimental_setAppUpdateAuto({ enabled }),
        );
      },
    }),
    builtinSource(describeService(AppUpgrade), {
      async apply(caller, ...args) {
        const [input] = confirm.parse(args);
        return update.parse(await api(caller).applyAppUpdate(input));
      },
    }),
  ];
}
