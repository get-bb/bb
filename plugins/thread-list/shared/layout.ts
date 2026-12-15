import { defineService, state, remote } from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import {
  PREFERENCE_KEYS,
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
export const layout = defineService(
  ":layout",
  {
    current: state({
      method: "listPreferences",
      legacyTag: "preferences",
      input: z.null(),
      output: z.object({ preferences: preferenceValuesSchema }).strict(),
    }),
    set: remote({
      method: "setPreference",
      input: z
        .object({
          key: preferenceKeySchema,
          value: z.unknown(),
          origin: z.string().min(1).optional(),
        })
        .strict(),
      output: changeResult,
    }),
    reset: remote({
      method: "resetPreference",
      input: z.object({ key: preferenceKeySchema }).strict(),
      output: changeResult,
    }),
  },
  {
    events: { changed: preferencesChangedSignalSchema },
    channels: { changed: PREFERENCES_CHANGED_CHANNEL },
  },
);
