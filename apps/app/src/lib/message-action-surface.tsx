import { createContext, useContext, useMemo } from "react";
import type { ExperimentalMessageActionSurface } from "@get-bb/plugin-sdk";
import {
  usePluginSlotKind,
  type PluginMessageActionSlot,
} from "./plugin-slots";

const MessageActionSurfaceContext =
  createContext<ExperimentalMessageActionSurface>("thread-view");

export const MessageActionSurfaceProvider =
  MessageActionSurfaceContext.Provider;

export function useSurfaceMessageActionSlots(): readonly PluginMessageActionSlot[] {
  const surface = useContext(MessageActionSurfaceContext);
  const pluginSlots = usePluginSlotKind("messageActions");
  return useMemo(
    () =>
      pluginSlots.filter((slot) =>
        slot.experimental_surfaces.includes(surface),
      ),
    [pluginSlots, surface],
  );
}
