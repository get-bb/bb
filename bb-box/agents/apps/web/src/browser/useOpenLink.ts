import { type ScopedThreadRef } from "@bb-box/agents-shared/types";
import { readLocalApi } from "~/localApi";

/**
 * Failed settings reads reject without opening a browser. The promise also
 * rejects if the system-browser fallback fails.
 */
export function useOpenLink(threadRef: ScopedThreadRef | null | undefined): (
  url: string,
  options?: {
    readonly event?: {
      readonly metaKey: boolean;
      readonly ctrlKey: boolean;
      readonly button?: number | undefined;
    };
    readonly threadRef?: ScopedThreadRef | undefined;
  },
) => Promise<void> {
  // agents: there is no in-app browser, so every link opens in the system's.
  return async (url) => {
    const api = readLocalApi();
    if (!api) throw new Error("Link opening is unavailable.");
    await api.shell.openExternal(url);
  };
}
