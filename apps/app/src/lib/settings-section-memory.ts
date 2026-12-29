import { useEffect, useMemo } from "react";
import { z } from "zod";
import { CORE_PLUGIN_ID, experimentKeys } from "@bb/domain";
import type { IconName } from "@bb/shared-ui/icon";
import { createLastKnownCache } from "@/lib/last-known-cache";
import {
  usePluginFrontendBootComplete,
  usePluginFrontendsSettled,
} from "@/lib/plugin-frontend-boot-state";
import { useIsPluginFrontendSettled, usePluginSlotKind } from "./plugin-slots";
import {
  getSettingsSectionPath,
  readSettingsSections,
  type SettingsNavSection,
} from "./settings-sections";

const words = z.array(z.string());
const rememberedSectionSchema = z.object({
  id: z.string().min(1),
  pluginId: z.string().min(1),
  order: z.number(),
  label: z.string(),
  icon: z.string().transform((name) => name as IconName),
  description: z.string().optional(),
  experiments: z.array(z.enum(experimentKeys)).optional(),
  ownedByOwner: z.enum(["all", "most"]).optional(),
  layout: z.enum(["page", "own-header", "full-width"]).optional(),
  search: z.object({
    keywords: words,
    settings: z.array(z.object({ keywords: words, title: z.string() })),
  }),
});
type RememberedSection = z.infer<typeof rememberedSectionSchema>;

const cache = createLastKnownCache({
  prefix: "bb.settings-sections",
  version: "1",
  schema: z.array(rememberedSectionSchema),
});
const CACHE_KEY = cache.key("all");

export function rememberSettingsSections(
  sections: readonly SettingsNavSection[],
): void {
  cache.write(
    CACHE_KEY,
    sections.map((section) => rememberedSectionSchema.parse(section)),
  );
}

export function mergeSettingsSections(
  live: readonly SettingsNavSection[],
  remembered: readonly RememberedSection[],
  isPluginSettled: (pluginId: string) => boolean,
): readonly SettingsNavSection[] {
  const known = new Set(live.map(({ id }) => id));
  const waiting = remembered
    .filter(({ id, pluginId }) => !known.has(id) && !isPluginSettled(pluginId))
    .map((section) => ({
      ...section,
      to: getSettingsSectionPath(section.id),
      generation: 0,
      component: null,
    }));
  if (waiting.length === 0) return live;
  return [...live, ...waiting].sort((left, right) => left.order - right.order);
}

export function useSettingsSections(): readonly SettingsNavSection[] {
  const slots = usePluginSlotKind("appSlots");
  const settled = usePluginFrontendsSettled();
  const isPluginSettled = useIsPluginFrontendSettled();
  const remembered = useMemo(
    () => (settled ? [] : (cache.read(CACHE_KEY) ?? [])),
    [settled],
  );
  return useMemo(
    () =>
      mergeSettingsSections(
        readSettingsSections(slots),
        remembered,
        isPluginSettled,
      ),
    [isPluginSettled, remembered, slots],
  );
}

export function useRememberSettingsSections(): void {
  const bootComplete = usePluginFrontendBootComplete();
  const slots = usePluginSlotKind("appSlots");
  useEffect(() => {
    if (!bootComplete) return;
    rememberSettingsSections(
      readSettingsSections(slots).filter(
        ({ pluginId }) => pluginId !== CORE_PLUGIN_ID,
      ),
    );
  }, [bootComplete, slots]);
}
