import * as Schema from "effect/Schema";

import { useLocalStorage } from "./useLocalStorage";

/** agents: whether the sidebar lists a thread on one line (the default) or as a card. */
export const AGENTS_SIDEBAR_LINES_KEY = "agents:sidebar:lines";

/**
 * agents: one line a thread, grouped by day, as BB lists its own (agentsSidebarLines.ts), or a
 * card a thread, on two lines, which may be dragged between sections. Kept with the person's
 * other choices; set in Agents' settings, General > Threads ("Threads as cards in the sidebar").
 */
export function useSidebarLines() {
  return useLocalStorage(AGENTS_SIDEBAR_LINES_KEY, true, Schema.Boolean);
}
