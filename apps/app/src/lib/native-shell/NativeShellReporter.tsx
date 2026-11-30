import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import {
  getNativeShell,
  shellReportPath,
  shellReportReady,
} from "./native-shell";
import { useNativeShellSafeArea } from "./native-shell-api";

export function NativeShellReporter() {
  const shell = getNativeShell();
  const location = useLocation();
  const path = `${location.pathname}${location.search}`;
  const hasReportedReady = useRef(false);
  const bottomInset = useNativeShellSafeArea()?.bottom ?? null;

  useEffect(() => {
    if (bottomInset === null) return;
    const style = document.documentElement.style;
    style.setProperty("--bb-safe-area-bottom", `${bottomInset}px`);
    return () => {
      style.removeProperty("--bb-safe-area-bottom");
    };
  }, [bottomInset]);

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
