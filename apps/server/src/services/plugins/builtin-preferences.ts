import { z } from "zod";
import { UI_PREFERENCE_KEYS, parseUiPreferenceValue } from "@bb/domain";
import { updateUiPreferenceRequestSchema } from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  Preferences,
  PreferenceEdits,
  type PreferenceSnapshot,
  type PreferenceReceipt,
  type PreferenceKey,
} from "@get-bb/plugin/preferences";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const empty = z.tuple([]);
const keySchema = z.enum(UI_PREFERENCE_KEYS);
const change = z.tuple([keySchema, updateUiPreferenceRequestSchema]);
const target = z.tuple([keySchema]);
type Api = PluginBbSdk["system"]["uiPreferences"];
export function builtinPreferences(api: (caller: ServiceCaller) => Api) {
  return [
    builtinSource(describeService(Preferences), {
      async list(caller, ...args): Promise<PreferenceSnapshot> {
        const signal = takeReadSignal(caller, args, 0);
        empty.parse(args);
        const data = await api(caller).list({ signal });
        signal.throwIfAborted();
        return data;
      },
    }),
    builtinSource(describeService(PreferenceEdits), {
      async set(caller, ...args): Promise<PreferenceReceipt<PreferenceKey>> {
        const [key, { expectedRevision, value }] = change.parse(args);
        const parsed = parseUiPreferenceValue(key, value);
        if (!parsed.success) throw Error(parsed.message);
        return api(caller).set({ key, expectedRevision, value: parsed.value });
      },
      async reset(caller, ...args): Promise<PreferenceReceipt<PreferenceKey>> {
        const [key] = target.parse(args);
        return api(caller).reset({ key });
      },
    }),
  ];
}
