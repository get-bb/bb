import { useOtherPerson } from "@/hooks/queries/people-queries";
import { cn } from "@bb/shared-ui/lib/utils";
import { copyToClipboard, copyToClipboardWithToast } from "@/lib/clipboard";
import type { PromptTextMention } from "@bb/domain";
import { useMemo } from "react";
import { CollapsibleMessageText } from "./ConversationMessageContent";
import { MessageActionBar } from "./MessageActionBar";
import type { ThreadTimelineMessageAction } from "./types";

const NO_MENTIONS: readonly PromptTextMention[] = [];
const CORE = "bb";

export function PeopleNoteRow({
  continuesRun,
  senderUserId,
  text,
  timestamp,
}: {
  continuesRun: boolean;
  senderUserId: string;
  text: string;
  timestamp: number;
}) {
  const sender = useOtherPerson(senderUserId);
  const side = sender === null ? "end" : "start";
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
      <div
        className={cn(
          "group/message flex w-fit max-w-[70%] flex-col",
          side === "end" ? "ml-auto items-end" : "items-start",
        )}
      >
        <div className="max-w-full rounded-xl border border-dashed border-border px-4 py-2.5 text-sm leading-relaxed text-foreground">
          {continuesRun ? null : (
            <div className="text-xs text-muted-foreground">
              {sender === null ? (
                "To people here"
              ) : (
                <>
                  <span className={cn("font-medium", sender.textColor)}>
                    {sender.name}
                  </span>{" "}
                  to people here
                </>
              )}
            </div>
          )}
          <CollapsibleMessageText mentions={NO_MENTIONS} text={text} />
        </div>
        <MessageActionBar
          timestamp={timestamp}
          alignment={side}
          underBubble
          mobileActionDisplay="overflow"
          actions={actions}
        />
      </div>
    </div>
  );
}
