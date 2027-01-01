import { useState } from "react";
import type { AgentMessageSummary } from "@get-bb/plugin/ui";
import type {
  FilesProps,
  MessageProps,
  OptionsProps,
  ReactionsProps,
  WorkingProps,
} from "../contract";
import "./parts.css";

function together(
  message: AgentMessageSummary,
  neighbor: AgentMessageSummary | null,
) {
  return (
    neighbor?.role === "assistant" &&
    Math.abs(message.createdAt - neighbor.createdAt) < 30 * 60 * 1000 &&
    new Date(message.createdAt).toDateString() ===
      new Date(neighbor.createdAt).toDateString()
  );
}

function Message({
  message,
  previousMessage,
  nextMessage,
  actions,
  children,
  below,
}: MessageProps) {
  const [arriving] = useState(() => Date.now() - message.createdAt < 3000);
  const mine = message.role === "user";
  const bubble = children ? (
    <div
      className="agent-chat-bubble text-sm leading-relaxed text-foreground"
      data-mine={mine || undefined}
      data-arriving={arriving || undefined}
    >
      {children}
    </div>
  ) : null;
  const cards = below ? <div className="agent-chat-below">{below}</div> : null;
  if (mine)
    return (
      <>
        {bubble}
        {cards}
        <div className="agent-chat-mine-actions">{actions}</div>
      </>
    );
  return (
    <div
      className="agent-chat"
      data-follows={together(message, previousMessage) || undefined}
      data-continues={together(message, nextMessage) || undefined}
    >
      <div className="agent-chat-body">
        {bubble}
        {cards}
      </div>
      <div className="agent-chat-actions">{actions}</div>
    </div>
  );
}

function Working({ portrait, label = "Thinking" }: WorkingProps) {
  return (
    <div className="agent-chat-working" role="status">
      <span className="agent-chat-portrait">{portrait}</span>
      <span className="agent-chat-shimmer text-sm">{label}</span>
    </div>
  );
}

function File({
  file: { name, preview, src },
  unavailable,
}: {
  file: FilesProps["files"][number];
  unavailable?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed && unavailable)
    return (
      <span>
        Couldn’t load {name}. {unavailable}
      </span>
    );
  return preview && !failed ? (
    <a href={src} target="_blank" rel="noreferrer">
      <img
        loading="lazy"
        alt={name}
        src={src}
        onError={() => setFailed(true)}
      />
    </a>
  ) : (
    <a href={src} download={name}>
      Download {name}
    </a>
  );
}

function Files({ files, unavailable }: FilesProps) {
  return files.length > 0 ? (
    <div className="agent-chat-files">
      {files.map((file) => (
        <File key={file.src} file={file} unavailable={unavailable} />
      ))}
    </div>
  ) : null;
}

function Options({ options, selected, answer, onPick }: OptionsProps) {
  const [sent, setSent] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const chosen = selected ?? sent;
  async function pick(index: number) {
    if (!onPick) return;
    setError("");
    setSending(true);
    try {
      await onPick(index);
      setSent(index);
    } catch (e) {
      setError(
        (e instanceof Error && e.message) || "Couldn’t send this choice.",
      );
    } finally {
      setSending(false);
    }
  }
  return (
    <div
      className="agent-chat-options"
      role="group"
      aria-label="Reply options"
      aria-busy={sending}
    >
      {options.map((option, i) => (
        <button
          type="button"
          key={i}
          aria-pressed={chosen === i}
          disabled={!onPick || sending || chosen !== null || !!answer}
          onClick={() => void pick(i)}
        >
          <span>
            {option.label}
            {option.detail && <small>{option.detail}</small>}
          </span>
          {chosen === i && <span aria-hidden="true">✓</span>}
        </button>
      ))}
      {answer && chosen === null && <small>Answered: {answer}</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

function Reactions({ values }: ReactionsProps) {
  return (
    <span
      className="agent-chat-reactions"
      role="img"
      aria-label={"Reactions: " + values.join(" ")}
    >
      {values.join(" ")}
    </span>
  );
}

export const parts = { Message, Working, Files, Options, Reactions };
