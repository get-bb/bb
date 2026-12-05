import { z } from "zod";
import {
  parseUiPreferenceValue,
  type UiPreferenceKey,
  type UiPreferenceValue,
} from "@bb/domain";
import { createLastKnownCache } from "@/lib/last-known-cache";
import type { LastKnownPreferenceStore } from "./synced-preference-atom";

export function createLastKnownPreferenceStore<Key extends UiPreferenceKey>(
  preferenceKey: Key,
  prefix: string,
): LastKnownPreferenceStore<UiPreferenceValue<Key>> {
  const cache = createLastKnownCache({
    prefix,
    version: "1",
    schema: z.custom<UiPreferenceValue<Key>>(
      (value) => parseUiPreferenceValue(preferenceKey, value).success,
    ),
  });
  const key = cache.key();
  return {
    read: () => cache.read(key),
    write: (value) => cache.write(key, value),
  };
}
