import type { ScopedThreadRef } from "@bb-box/agents-shared/types";

import {
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";

export function revealThreadTerminal(
  threadRef: ScopedThreadRef,
  terminalId: string,
) {
  const panels = useRightPanelStore.getState();
  const surface = selectThreadRightPanelState(
    panels.byThreadKey,
    threadRef,
  ).surfaces.find(
    (surface) =>
      surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
  );
  if (surface) {
    panels.activateTerminal(threadRef, surface.id, terminalId);
    panels.activateSurface(threadRef, surface.id);
    return;
  }
  useTerminalUiStateStore.getState().ensureTerminal(threadRef, terminalId, {
    open: true,
    active: true,
  });
}
