/**
 * do-code: what a teammate who may not write sees where the composer would be. The workspace's
 * owner (or an admin) may stop a run in any thread they can see (`threads.stop`), so while one
 * runs they are offered Stop here (`onStop`). Watch is offered where the backend serves it.
 */
import { useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { toastManager } from "~/toasts";
import { serves } from "~/served";
import { isWatching, usePeople, watchThread } from "./store";

export function ThreadReadOnlyBar({
  threadId,
  onStop,
}: {
  threadId: string;
  onStop?: (() => Promise<void>) | undefined;
}) {
  const people = usePeople();
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const thread = people.threads.get(threadId);
  const owner = thread?.ownerName ?? "A teammate";
  const watching = isWatching(thread);
  const toggle = async () => {
    setBusy(true);
    try {
      await watchThread(threadId, !watching);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: watching ? "Could not stop watching" : "Could not watch this thread",
        description: error instanceof Error ? error.message : undefined,
      });
    }
    setBusy(false);
  };
  const stop = async () => {
    setStopping(true);
    await onStop?.();
    setStopping(false);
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
      {onStop === undefined ? null : (
        <Button
          size="sm"
          label="Stop"
          isLoading={stopping}
          onClick={() => void stop()}
          data-people-stop="true"
        />
      )}
      {thread === undefined || !serves("threads.watch") ? null : (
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
