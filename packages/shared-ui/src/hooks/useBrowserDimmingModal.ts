import { createWindowCounter } from "./createWindowCounter";

const browserDimmingModals = createWindowCounter(
  Symbol.for("bb.browser-dimming-modal-count.v1"),
  "bb:browser-dimming-modal-change",
);

export function useBrowserDimmingModal(active: boolean): void {
  browserDimmingModals.useCount(active);
}

export function useIsBrowserDimmingModalOpen(): boolean {
  return browserDimmingModals.useIsCounted();
}
