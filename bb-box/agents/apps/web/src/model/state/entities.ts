import { ThreadId, type ScopedThreadRef } from "@bb-box/agents-shared/types";

export function threadKey(ref: ScopedThreadRef): string {
  return ref.threadId;
}

export function parseThreadKey(key: string): ScopedThreadRef {
  return { threadId: ThreadId.make(key) };
}

export function threadRefsEqual(
  left: ReadonlyArray<ScopedThreadRef>,
  right: ReadonlyArray<ScopedThreadRef>,
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (ref, index) =>
        right[index] != null && ref.threadId === right[index]?.threadId,
    )
  );
}

export function arrayElementsEqual<A>(
  left: ReadonlyArray<A>,
  right: ReadonlyArray<A>,
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}
