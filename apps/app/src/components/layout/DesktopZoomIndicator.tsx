import { useEffect, useState } from "react";
import { defineSplit } from "@/lib/define-split";
import { getBbDesktopInfo } from "@/lib/bb-desktop";
import { queueSplitPreload } from "@/lib/split-prefetch";
import type {
  DesktopZoomChange,
  DesktopZoomToolbarProps,
} from "./DesktopZoomToolbar";

const DesktopZoomToolbar = defineSplit<DesktopZoomToolbarProps>({
  id: "desktop-zoom-toolbar",
  load: () =>
    import("./DesktopZoomToolbar").then((module) => module.DesktopZoomToolbar),
  loading: () => null,
  tier: "intent",
});

export function DesktopZoomIndicator() {
  const onZoomChange = getBbDesktopInfo()?.onZoomChange;
  const [change, setChange] = useState<DesktopZoomChange | null>(null);

  useEffect(() => {
    if (onZoomChange === undefined) return;
    queueSplitPreload(DesktopZoomToolbar.preload);
    return onZoomChange((zoomFactor) => {
      setChange((previous) => ({
        zoomFactor,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
    });
  }, [onZoomChange]);

  return change === null ? null : (
    <DesktopZoomToolbar change={change} onHidden={() => setChange(null)} />
  );
}
