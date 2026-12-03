import { createContext, useContext, useMemo } from "react";
import type { ExperimentalMessageActionSurface } from "@get-bb/plugin-sdk";
import coreMessageActions from "@/core-contributions/message-actions";
import { collectCoreContributionSlots } from "./core-contributions";
import {
  usePluginSlotKind,
  type PluginMessageActionSlot,
} from "./plugin-slots";

export const CORE_MESSAGE_ACTION_SLOTS: readonly PluginMessageActionSlot[] =
  collectCoreContributionSlots(coreMessageActions, "messageActions");

const MessageActionSurfaceContext =
  createContext<ExperimentalMessageActionSurface>("thread-view");

export const MessageActionSurfaceProvider =
  MessageActionSurfaceContext.Provider;

export function useSurfaceMessageActionSlots(): readonly PluginMessageActionSlot[] {
  const surface = useContext(MessageActionSurfaceContext);
  const pluginSlots = usePluginSlotKind("messageActions");
  return useMemo(
    () =>
      [...CORE_MESSAGE_ACTION_SLOTS, ...pluginSlots].filter((slot) =>
        slot.experimental_surfaces.includes(surface),
      ),
    [pluginSlots, surface],
  );
}
