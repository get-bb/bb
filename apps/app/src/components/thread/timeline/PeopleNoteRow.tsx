import { useNameOfOther } from "@/hooks/queries/people-queries";
import { copyToClipboard, copyToClipboardWithToast } from "@/lib/clipboard";
import type { PromptTextMention } from "@bb/domain";
import { useMemo } from "react";
import { CollapsibleMessageText } from "./ConversationMessageContent";
import { MessageActionBar } from "./MessageActionBar";
import type { ThreadTimelineMessageAction } from "./types";

const NO_MENTIONS: readonly PromptTextMention[] = [];
const CORE = "bb";

/** What somebody wrote to the other people here. The agent wasn't started. */
export function PeopleNoteRow({
  senderUserId,
  text,
  timestamp,
}: {
  senderUserId: string;
  text: string;
  timestamp: number;
}) {
  const sender = useNameOfOther(senderUserId) ?? "You";
  const actions = useMemo<readonly ThreadTimelineMessageAction[]>(
    () => [
      {
        key: "copy",
        pluginId: CORE,
        icon: "Copy",
        label: "Copy message",
        placement: "inline",
        disabled: false,
        run: async (invokedFrom, confirm) => {
          if (invokedFrom !== "button") await copyToClipboardWithToast(text);
          else if (await copyToClipboard({ text })) confirm?.();
        },
      },
    ],
    [text],
  );
  return (
    <div className="w-full" data-message-column="">
      <div className="group/message ml-auto flex w-fit max-w-[70%] flex-col items-end">
        <div className="mb-1 text-xs text-muted-foreground">
          {sender} to people here
        </div>
        <div className="max-w-full rounded-xl border border-dashed border-border px-4 py-2.5 text-sm leading-relaxed text-foreground">
          <CollapsibleMessageText mentions={NO_MENTIONS} text={text} />
        </div>
        <MessageActionBar
          timestamp={timestamp}
          alignment="end"
          mobileActionDisplay="overflow"
          actions={actions}
        />
      </div>
    </div>
  );
}
