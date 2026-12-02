import { Drawer } from "@astryxdesign/core/Drawer";
import { type ReactNode } from "react";

/**
 * A thread's right panel on a screen too narrow to set it beside the conversation: an Astryx
 * Drawer from the end edge, over the main view. Its content stays mounted while it is closed,
 * so a terminal or a preview keeps its state.
 */
export function RightPanelSheet(props: {
  /** Kept for the callers; the Drawer's slide is Astryx's own. */
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer
      isOpen={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      label="Right panel"
      side="end"
      width="clamp(20rem, 42vw, 28rem)"
      padding={0}
      data-swipe-sheet="" // do-code: a swipe may start here (doCodeSwipe.ts)
      // What the composer's focus redirect (composerFocusRedirect.ts) and the swipe e2e test
      // find an open right panel sheet by.
      data-slot="sheet-popup"
      data-open={props.open ? "" : undefined}
    >
      <div className="flex h-full min-h-0 flex-col">{props.children}</div>
    </Drawer>
  );
}
