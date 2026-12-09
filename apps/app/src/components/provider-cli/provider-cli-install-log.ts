import type { ProviderCliInstallLogDialogState } from "@/components/dialogs/ProviderCliInstallLogDialog";

let logDialogState: ProviderCliInstallLogDialogState | null = null;
const listeners = new Set<() => void>();

function setLogDialogState(next: ProviderCliInstallLogDialogState | null) {
  logDialogState = next;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeProviderCliInstallLog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getProviderCliInstallLogState(): ProviderCliInstallLogDialogState | null {
  return logDialogState;
}

export function openProviderCliInstallLog(
  state: ProviderCliInstallLogDialogState,
): void {
  setLogDialogState(state);
}

export function closeProviderCliInstallLog(): void {
  setLogDialogState(null);
}
