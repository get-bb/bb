import { useRealtimeConnectionState } from "@get-bb/plugin/ui";
import { useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/experimental";
import { useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { closeShare, QUESTIONS, useShareDialog } from "../dialog";
import { refreshLive, useLive } from "../live";
import type { Place } from "../people";
import { keyOf, PlacePanel } from "./PlacePanel";
import { QuestionList } from "./Questions";

function Title({ place }: { place: Place }) {
  const sharing = useService(Sharing);
  const { value } = useLive(keyOf(place), () => sharing.access(place));
  return value === undefined
    ? "Share"
    : value.place.level === "server"
      ? "Share this bb"
      : `Share ${value.place.title}`;
}

export function ShareDialog() {
  const place = useShareDialog();
  const state = useRealtimeConnectionState();
  // bb closes the connection of someone whose rights changed.
  useEffect(() => {
    if (state === "connected") refreshLive();
  }, [state]);
  return (
    <Dialog
      open={place !== null}
      onOpenChange={(open) => {
        if (!open) closeShare();
      }}
    >
      {place === null ? null : (
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogTitle className="truncate pr-6">
            {place === QUESTIONS ? (
              "Waiting for an answer"
            ) : (
              <Title place={place} />
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {place === QUESTIONS
              ? "The threads whose agent asks something."
              : "Who can see it, and what they can do."}
          </DialogDescription>
          {place === QUESTIONS ? (
            <QuestionList onOpen={closeShare} />
          ) : (
            <PlacePanel place={place} />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
