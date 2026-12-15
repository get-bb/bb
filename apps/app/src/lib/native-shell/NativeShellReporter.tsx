import type { SafeAreaInsets } from "@bb/mobile-bridge";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import {
  getNativeShell,
  shellReportPath,
  shellReportReady,
} from "./native-shell";

export function NativeShellReporter() {
  const shell = getNativeShell();
  const location = useLocation();
  const path = `${location.pathname}${location.search}`;
  const hasReportedReady = useRef(false);

  useEffect(() => {
    if (shell === null || !shell.has("safe-area")) return;
    const style = document.documentElement.style;
    const applyInsets = ({ top, bottom }: SafeAreaInsets) => {
      if (shell.handshake.platform === "android") {
        style.setProperty("--bb-safe-area-top", `${top}px`);
      }
      style.setProperty("--bb-safe-area-bottom", `${bottom}px`);
    };
    applyInsets(shell.safeArea());
    const unsubscribe = shell.subscribe((event) => {
      if (event.type === "safe-area") applyInsets(event.safeArea);
    });
    return () => {
      unsubscribe();
      style.removeProperty("--bb-safe-area-top");
      style.removeProperty("--bb-safe-area-bottom");
    };
  }, [shell]);

  useEffect(() => {
    if (shell === null || hasReportedReady.current) return;
    hasReportedReady.current = true;
    shellReportReady(path);
  }, [path, shell]);

  useEffect(() => {
    if (shell === null) return;
    shellReportPath(document.title, path);
  }, [path, shell]);

  return null;
}
