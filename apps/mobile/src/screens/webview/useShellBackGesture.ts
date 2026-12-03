import { useState } from "react";
import type { NativeShellHandshake } from "@bb/mobile-bridge";
import {
  disarmBackGestureOnLoadStart,
  webViewBackGestureProps,
  type PageBackGestureReport,
} from "@/lib/shell/shell-back-gesture";

export function useShellBackGesture(
  platform: NativeShellHandshake["platform"],
  pageScope: string,
): {
  onBackGesture: (enabled: boolean) => void;
  onLoadStart: () => void;
  webViewProps: ReturnType<typeof webViewBackGestureProps>;
} {
  const [report, setReport] = useState<PageBackGestureReport | null>(null);
  return {
    onBackGesture: (enabled) => setReport({ scope: pageScope, enabled }),
    onLoadStart: () => setReport(disarmBackGestureOnLoadStart),
    webViewProps: webViewBackGestureProps(platform, report, pageScope),
  };
}
