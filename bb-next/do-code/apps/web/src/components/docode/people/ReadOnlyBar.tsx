/** do-code: what a teammate who may not write sees where the composer would be. */
import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { isWatching, usePeople, watchThread } from "./store";

export function ThreadReadOnlyBar({ threadId }: { threadId: string }) {
  const people = usePeople();
  const [busy, setBusy] = useState(false);
  const thread = people.threads.get(threadId);
  const owner = thread?.ownerName ?? "A teammate";
  const watching = isWatching(thread);
  const toggle = async () => {
    setBusy(true);
    try {
      await watchThread(threadId, !watching);
    } catch {
      // The row says what is true once the next event arrives.
    }
    setBusy(false);
  };
  return (
    <div
      data-people-read-only="true"
      className="mx-auto flex w-full max-w-3xl items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-muted-foreground text-sm"
    >
      <p className="min-w-0 flex-1">
        <span className="text-foreground">{owner}'s thread.</span>{" "}
        {watching ? "You are watching: it is in your inbox." : "Read-only."}{" "}
        <span className="text-muted-foreground">
          {owner} can add you as a collaborator to write here.
        </span>
      </p>
      {thread === undefined ? null : (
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
