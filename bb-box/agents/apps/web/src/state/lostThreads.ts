// agents: the threads the person may no longer read, since the page had them (`Page.onLost`:
// a private thread they were taken out of, or one deleted). The client has dropped its state,
// its past and its row already; here its draft goes too, and the thread's address says it is
// not theirs at once (`useTeammateThread`), without asking the backend again. A thread whose
// row comes back (added again) is theirs again.
import type { ThreadId } from "@bb-box/agents-shared/types";

import { useComposerDraftStore } from "../composerDraftStore";
import { scopeThreadRef } from "../model/environment/scoped";
import { thisPage } from "../page";
import { threadRowsStore } from "./threadRows";

const lost = new Set<string>();
const listeners = new Set<() => void>();
let watching = false;

const changed = () => {
  for (const listener of [...listeners]) listener();
};

/** Start dropping what the web app holds of a thread the person loses. Once per page. */
export function watchLostThreads(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  thisPage().onLost((threadId) => {
    useComposerDraftStore
      .getState()
      .clearDraftThread(scopeThreadRef(threadId as ThreadId));
    lost.add(threadId);
    changed();
  });
  void threadRowsStore().then((rows) =>
    rows?.onPut((threadId) => {
      if (lost.delete(threadId)) changed();
    }),
  );
}

/** Whether the person lost this thread while the page had it. */
export const isLostThread = (threadId: string): boolean => lost.has(threadId);

export function subscribeLostThreads(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
