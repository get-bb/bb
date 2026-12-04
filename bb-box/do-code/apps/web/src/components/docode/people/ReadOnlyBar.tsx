/**
 * do-code: what someone who did not create a thread sees where the composer would be: whose
 * thread it is, and that only they write in it (or that it does not run, its creator having
 * left). Watch is offered where the backend serves it: it is the reader's own.
 */
import { useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { toastManager } from "~/toasts";
import { serves } from "~/served";
import {
  creatorGone,
  isWatching,
  refreshMembers,
  usePeople,
  watchThread,
} from "./store";

export function ThreadReadOnlyBar({ threadId }: { threadId: string }) {
  const people = usePeople();
  const [busy, setBusy] = useState(false);
  const thread = people.threads.get(threadId);
  // Who is here is read again as another's thread is opened: its creator may have left since.
  useEffect(() => void refreshMembers(), [threadId]);
  const owner = thread?.ownerName ?? "A teammate";
  const gone = creatorGone(people, thread);
  const watching = isWatching(thread);
  const toggle = async () => {
    setBusy(true);
    try {
      await watchThread(threadId, !watching);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: watching
          ? "Could not stop watching"
          : "Could not watch this thread",
        description: error instanceof Error ? error.message : undefined,
      });
    }
    setBusy(false);
  };
  return (
    <div
      data-people-read-only={gone ? "creator-gone" : "true"}
      className="mx-auto flex w-full max-w-3xl items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-muted-foreground text-sm"
    >
      <p className="min-w-0 flex-1">
        {gone ? (
          // The backend's words, as its refusal says them.
          `${owner} created this thread and is no longer a member here, so it cannot run.`
        ) : (
          <>
            <span className="text-foreground">{owner}'s thread.</span> Only{" "}
            {owner} can write in it.
          </>
        )}
        {watching ? " You are watching: you are told when it finishes." : null}
      </p>
      {thread === undefined || gone || !serves("threads.watch") ? null : (
        <Button
          size="sm"
          label={watching ? "Stop watching" : "Watch"}
          isLoading={busy}
          onClick={() => void toggle()}
          data-people-watch={watching ? "on" : "off"}
        />
      )}
    </div>
  );
}
