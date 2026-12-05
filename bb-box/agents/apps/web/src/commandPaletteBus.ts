import { useLayoutEffect } from "react";

// Whether the command palette is open, kept by the palette itself: the window's key handlers
// ask on every key, and searching the document for it each time cost more than the key did.
const open = { count: 0 };

export function isCommandPaletteOpen(): boolean {
  return open.count > 0;
}

/** The palette is open from now until what is returned is called. */
export function markCommandPaletteOpen(): () => void {
  open.count += 1;
  return () => {
    open.count -= 1;
  };
}

/** For the palette: it counts as open while `isOpen` holds. */
export function useCommandPaletteOpen(isOpen: boolean): void {
  useLayoutEffect(
    () => (isOpen ? markCommandPaletteOpen() : undefined),
    [isOpen],
  );
}
