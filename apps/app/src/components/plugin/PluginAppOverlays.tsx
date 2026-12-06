import { memo } from "react";
import { observeNativeChromeLayerHost } from "@/lib/native-chrome";
import {
  usePluginSlotKind,
  type ExperimentalAppOverlaySlot,
} from "@/lib/plugin-slots";
import { PluginSlotMount } from "./PluginSlotMount";

const PluginAppOverlay = memo(function PluginAppOverlay({
  slot,
}: {
  slot: ExperimentalAppOverlaySlot;
}) {
  const Component = slot.component;
  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind="appOverlay"
      slotId={slot.id}
      crashFallback={null}
    >
      <Component />
    </PluginSlotMount>
  );
});

export function PluginAppOverlays() {
  const appOverlays = usePluginSlotKind("appOverlays");
  if (appOverlays.length === 0) return null;

  return (
    <div
      ref={observeNativeChromeLayerHost}
      data-bb-plugin-app-overlays=""
      className="contents"
    >
      {appOverlays.map((slot) => (
        <PluginAppOverlay
          key={`${slot.pluginId}/${slot.id}/${slot.generation}`}
          slot={slot}
        />
      ))}
    </div>
  );
}
