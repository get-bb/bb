import { scopeThreadRef } from "~/model/environment";
import type { ScopedThreadRef, ThreadId } from "@bb-box/agents-shared/types";
import { useState } from "react";

function toThreadRef(threadId: ThreadId | null): ScopedThreadRef | null {
  return threadId !== null ? scopeThreadRef(threadId) : null;
}

/**
 * Takes the thread object but keys on its ids: the shell changes identity on every update
 * during a run, and effects keyed on this ref must not re-run for that.
 */
export function useActiveThreadRef(
  thread: { readonly id: ThreadId } | null | undefined,
): ScopedThreadRef | null {
  const threadId = thread?.id ?? null;
  const [ref, setRef] = useState(() => toThreadRef(threadId));
  if ((ref?.threadId ?? null) !== threadId) {
    const next = toThreadRef(threadId);
    setRef(next);
    return next;
  }
  return ref;
}
