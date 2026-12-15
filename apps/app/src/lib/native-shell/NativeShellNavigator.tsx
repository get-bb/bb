import type { ShellToPageEvent } from "@bb/mobile-bridge";
import { useEffect, useEffectEvent } from "react";
import { useNavigate } from "react-router-dom";
import { getRootComposeRoutePath } from "@/lib/route-paths";
import { getNativeShell, shellReportCapabilities } from "./native-shell";

export function NativeShellNavigator() {
  const shell = getNativeShell();
  const navigate = useNavigate();
  const handleEvent = useEffectEvent((event: ShellToPageEvent) => {
    if (event.type === "navigate") void navigate(event.path);
    if (event.type === "shared-prompt") {
      void navigate(getRootComposeRoutePath(), {
        state: { initialPrompt: event.text, replaceInitialPrompt: true },
      });
    }
  });

  useEffect(() => {
    if (shell === null) return;
    const unsubscribe = shell.subscribe((event) => handleEvent(event));
    shellReportCapabilities(["navigate", "shared-prompt"]);
    return unsubscribe;
  }, [shell]);

  return null;
}
