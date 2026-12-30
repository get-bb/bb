import type { AgentMessageProps } from "@get-bb/plugin/ui";
import "./chat.css";

const pause = 30 * 60 * 1000;
const recent = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  hour: "numeric",
  minute: "2-digit",
});
const older = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function label(date: Date) {
  const week = new Date();
  week.setHours(0, 0, 0, 0);
  week.setDate(week.getDate() - 6);
  return (date >= week ? recent : older).format(date);
}

export function ChatMessage({
  message,
  previousMessage,
  content,
  actions,
}: AgentMessageProps) {
  const date = new Date(message.createdAt);
  const separate =
    !previousMessage ||
    message.createdAt - previousMessage.createdAt >= pause ||
    date.toDateString() !== new Date(previousMessage.createdAt).toDateString();
  const continued = !separate && message.role === previousMessage?.role;
  return (
    <div
      className="bots-chat"
      data-role={message.role}
      data-continued={continued || undefined}
    >
      {separate && <time dateTime={date.toISOString()}>{label(date)}</time>}
      <div className="bots-chat-line">
        <div className="bots-chat-bubble">{content}</div>
        <div className="bots-chat-menu">{actions}</div>
      </div>
    </div>
  );
}
