import { useLayoutEffect } from "react";

// How many model pickers are shown. The window's key handlers ask on every key: a count kept
// by the picker itself, where a search of the whole document for it was 2 ms a key.
const shown = { count: 0 };

export function isModelPickerOpen(): boolean {
  return shown.count > 0;
}

/** For the picker's content: it counts as open while it is mounted. */
export function useModelPickerShown(): void {
  useLayoutEffect(() => {
    shown.count += 1;
    return () => {
      shown.count -= 1;
    };
  }, []);
}
