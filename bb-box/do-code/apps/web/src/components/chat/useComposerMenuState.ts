import { useState } from "react";

export function useComposerMenuState(hidden = false) {
  const [open, setOpen] = useState(false);
  // A menu closed by hiding its trigger is not told it closed. Reset the stored state too, so
  // revealing the trigger cannot reopen it.
  if (hidden && open) {
    setOpen(false);
  }
  return [open && !hidden, setOpen] as const;
}
