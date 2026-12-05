import { ThreadId, type ScopedThreadRef } from "@bb-box/agents-shared/types";

export function scopeThreadRef(threadId: ThreadId): ScopedThreadRef {
  return { threadId };
}

/** A thread's key in client stores: its id. */
export function scopedThreadKey(ref: ScopedThreadRef): string {
  return ref.threadId;
}

export function parseScopedThreadKey(key: string): ScopedThreadRef | null {
  return key.length === 0 ? null : { threadId: ThreadId.make(key) };
}
