import { Sharing } from "@get-bb/plugin/bb-only";
import { useService } from "@get-bb/plugin/app";
import { Composer } from "@get-bb/plugin";
import { useEffect, useRef } from "react";
import { useLive } from "../live";
import { useMe } from "../people";
import { keyOf } from "./PlacePanel";

function useReadOnly(threadId: string | null): boolean {
  const sharing = useService(Sharing);
  const isOther = useMe()?.person?.isOwner === false;
  const place = { threadId: threadId ?? "" };
  const { value } = useLive(
    isOther && threadId !== null ? keyOf(place) : null,
    () => sharing.access(place),
  );
  return value?.role === "viewer";
}

export function ViewerNotice() {
  const composer = Composer.useCurrent();
  const { scope } = composer;
  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const readOnly = useReadOnly(threadId);
  const lock = useRef(composer.setInputLock);
  useEffect(() => {
    lock.current = composer.setInputLock;
  });
  useEffect(() => {
    if (!readOnly) return;
    lock.current(true);
    return () => lock.current(false);
  }, [readOnly]);
  if (readOnly)
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        You can read this thread, but not write in it. Someone who is an Admin
        here can change that.
      </p>
    );
  return null;
}
