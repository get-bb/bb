import { z } from "zod";
import { appKeybindingOverridesSchema } from "@bb/domain";
import { systemConfigResponseSchema } from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  Keyboard,
  KeyboardEdits,
  type KeyboardLayout,
} from "@get-bb/plugin/customization";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const replace = z.tuple([appKeybindingOverridesSchema]);
const layout: z.ZodType<KeyboardLayout> = systemConfigResponseSchema
  .pick({
    keybindings: true,
    defaultKeybindings: true,
    keybindingOverrides: true,
  })
  .strip();
type Api = PluginBbSdk["system"];
export function builtinKeyboard(api: (caller: ServiceCaller) => Api) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(Keyboard), {
      layout: read(
        z.tuple([]),
        (sdk, _, signal) => sdk.config({ signal }),
        layout,
      ),
    }),
    builtinSource(describeService(KeyboardEdits), {
      async replace(caller, ...args) {
        const [input] = replace.parse(args);
        return appKeybindingOverridesSchema.parse(
          await api(caller).updateKeyboardSettings(input),
        );
      },
    }),
  ];
}
