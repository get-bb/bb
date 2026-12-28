import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";
import {
  PREFERENCE_KEYS,
  PLUGIN_ID,
  PREFERENCES_CHANGED_CHANNEL,
  preferenceDefinitions,
  preferencesChangedSignalSchema,
  type PreferenceKey,
} from "./preferences.js";
const preferenceKeySchema = z.enum(
  PREFERENCE_KEYS as [PreferenceKey, ...PreferenceKey[]],
);

const preferenceValuesSchema = z.object(
  Object.fromEntries(
    PREFERENCE_KEYS.map((key) => [key, preferenceDefinitions[key].schema]),
  ) as {
    [Key in PreferenceKey]: (typeof preferenceDefinitions)[Key]["schema"];
  },
);

const changeResult = z
  .object({ key: preferenceKeySchema, value: z.unknown() })
  .strict();
export const LAYOUT_TAG = "preferences";

export const Layout = defineService(
  `${PLUGIN_ID}/layout`,
  {
    current: state({
      access: "own",
      alias: "listPreferences",
      tags: () => [LAYOUT_TAG],
      output: z.object({ preferences: preferenceValuesSchema }).strict(),
    }),
    set: method({
      access: "own",
      alias: "setPreference",
      input: z
        .object({
          key: preferenceKeySchema,
          value: z.unknown(),
          origin: z.string().min(1).optional(),
        })
        .strict(),
      output: changeResult,
    }),
    reset: method({
      access: "own",
      alias: "resetPreference",
      input: z.object({ key: preferenceKeySchema }).strict(),
      output: changeResult,
    }),
    changed: event(preferencesChangedSignalSchema, {
      access: "own",
      alias: PREFERENCES_CHANGED_CHANNEL,
    }),
  },
  {
    formerly: {
      [`${PLUGIN_ID}:layout`]: {
        current: "listPreferences",
        set: "set",
        reset: "reset",
      },
    },
  },
);
