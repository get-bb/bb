import { useAtomValue } from "@effect/atom-react";
import { Button } from "@astryxdesign/core/Button";
import { Text } from "@astryxdesign/core/Text";

import {
  undoLatestThreadAction,
  useThreadUndoNotice,
} from "../../hooks/showThreadUndoNotice";
import { shortcutLabelForCommand } from "../../keybindings";
import { keybindingsAtom } from "../../state/server";

/** What was just done to threads in the sidebar, with the way to take it back. */
export function SidebarThreadUndoNotice() {
  const notice = useThreadUndoNotice((state) => state.notice);
  const keybindings = useAtomValue(keybindingsAtom);

  if (!notice) return null;
  const shortcut = shortcutLabelForCommand(keybindings, "thread.undo");
  const noun = `${notice.action === "Discarded" ? "draft" : "thread"}${notice.count === 1 ? "" : "s"}`;

  return (
    <div
      role="status"
      data-sidebar-undo-notice=""
      className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background py-1 pr-1 pl-3 shadow-(--shadow-low)"
    >
      <Text type="supporting" maxLines={1} className="min-w-0 flex-1">
        {notice.action} {notice.count} {noun}
      </Text>
      <Button
        label={shortcut ? `${shortcut} to undo` : "Undo"}
        variant="ghost"
        size="sm"
        onClick={undoLatestThreadAction}
      />
    </div>
  );
}
