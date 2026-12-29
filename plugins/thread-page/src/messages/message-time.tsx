import { useState } from "react";
import type { Client, ThreadsView } from "@get-bb/plugin";
import type { MessageMetadataProps } from "@get-bb/plugin/ui";
import { usePointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import {
  formatShortMessageTime,
  MessageTime,
} from "@bb/shared-ui/message-time";

function InlineMessageTime({ message }: MessageMetadataProps) {
  const isPointerCoarse = usePointerCoarse();
  const [now] = useState(() => new Date());
  if (isPointerCoarse) return null;
  return (
    <MessageTime
      timestamp={message.createdAt}
      label={formatShortMessageTime(message.createdAt, now)}
    />
  );
}

export function addMessageTime(
  threadsView: Client<typeof ThreadsView, "app">,
): void {
  threadsView.messageMetadata.add({
    id: "time",
    placement: "actionRow",
    component: InlineMessageTime,
  });
}
