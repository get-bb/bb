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
  webViewProps: ReturnType<typeof webViewBackGestureProps> & {
    onLoadStart: () => void;
  };
} {
  const [report, setReport] = useState<PageBackGestureReport | null>(null);
  return {
    onBackGesture: (enabled) => setReport({ scope: pageScope, enabled }),
    webViewProps: {
      ...webViewBackGestureProps(platform, report, pageScope),
      onLoadStart: () => setReport(disarmBackGestureOnLoadStart),
    },
  };
}
