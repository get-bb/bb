// What is beside a thread, as marks that move when it does: the page that has the thread open
// asks for its panels when a mark moves and at no other time.
import type { ThreadState } from "@bb-box/agents-protocol";

/** A short mark of a value: the same for the same value, another for another. */
function markOf(value: unknown): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(value))
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(36);
}

export type Beside = { readonly panels: string };

/**
 * The marks of what is beside a thread. The page that has the thread open hears every change to
 * what the thread tracks and to its panels, so an open page that nothing happens in asks the
 * thread nothing. One with no panel says "" for its panels, and its page does not ask for them
 * until the mark moves.
 */
export function besideOf(state: Pick<ThreadState, "panels">): Beside {
  return {
    // "" while there is none, so that a page opening the thread knows there is nothing to ask.
    panels:
      (state.panels ?? []).length === 0
        ? ""
        : markOf(
            (state.panels ?? []).map((one) => [
              one.id,
              one.title,
              one.updatedAt,
            ]),
          ),
  };
}
