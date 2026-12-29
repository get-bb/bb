import { Sharing } from "@get-bb/plugin/experimental";
import { useService } from "@get-bb/plugin/app";
import { useComposer } from "@get-bb/plugin/ui";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Textarea } from "@/components/ui/textarea";
import { isNonImeKey } from "@/lib/ime-keyboard";
import { closeNote, useDraft, writeDraft } from "../notes";
import { useLive } from "../live";
import { useChange, useMe } from "../people";
import { keyOf } from "./PlacePanel";

const MENU_CLOSES_MS = 250;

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

export function PeopleNoteBox() {
  const composer = useComposer();
  const { scope } = composer;
  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const text = useDraft(threadId);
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
  if (threadId === null || text === null) return null;
  return <Box key={threadId} threadId={threadId} text={text} />;
}

function Box({ text, threadId }: { text: string; threadId: string }) {
  const sharing = useService(Sharing);
  const { busy, change } = useChange();
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const focus = () => input.current?.focus();
    focus();
    const afterMenu = window.setTimeout(focus, MENU_CLOSES_MS);
    return () => window.clearTimeout(afterMenu);
  }, []);
  const empty = text.trim() === "";

  const send = async () => {
    if (empty || busy) return;
    const sent = await change(() => sharing.writeNote({ threadId, text }));
    if (sent !== undefined) writeDraft(threadId, "");
    input.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isNonImeKey(event, "Escape")) closeNote(threadId);
    if (!isNonImeKey(event, "Enter") || event.shiftKey) return;
    event.preventDefault();
    void send();
  };

  return (
    <div className="flex items-end gap-1 p-2">
      <Textarea
        ref={input}
        aria-label="Write to the people in this thread"
        placeholder="Write to people here. It doesn't start the agent."
        rows={1}
        value={text}
        onChange={(event) => writeDraft(threadId, event.target.value)}
        onKeyDown={onKeyDown}
        className="field-sizing-content max-h-40 min-h-8 resize-none border-0 bg-transparent px-2 py-1.5 text-sm focus-visible:ring-0"
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={empty || busy}
        onClick={() => void send()}
      >
        Send to people
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label="Close"
        onClick={() => closeNote(threadId)}
      >
        <Icon name="X" className="size-4" />
      </Button>
    </div>
  );
}
