import { useState } from "react";
import { Ui } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import { GrokBot, type Approval, type Attachments } from "../contract";

function File({
  src,
  file,
}: {
  src: string;
  file: Attachments["files"][number];
}) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return <span>Couldn’t load {file.name}. Open it in Grok Bot.</span>;
  return file.preview ? (
    <a href={src} target="_blank" rel="noreferrer">
      <img
        loading="lazy"
        alt={file.name}
        src={src}
        onError={() => setFailed(true)}
      />
    </a>
  ) : (
    <a href={src} download={file.name}>
      Download {file.name}
    </a>
  );
}

export function Options({
  picker,
  onPick,
}: {
  picker: NonNullable<Attachments["picker"]>;
  onPick: (selection: number) => Promise<unknown>;
}) {
  const [sent, setSent] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const answer = picker.answer ?? sent;
  const known = picker.options.some((o) => o.label === answer);
  async function pick(index: number) {
    setError("");
    setSending(true);
    try {
      await onPick(index);
      setSent(picker.options[index].label);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t send this choice.");
    } finally {
      setSending(false);
    }
  }
  return (
    <div
      className="grok-bot-picker"
      role="group"
      aria-label="Reply options"
      aria-busy={sending}
    >
      {picker.options.map((option, i) => (
        <button
          type="button"
          key={i}
          aria-pressed={answer === option.label}
          disabled={!picker.open || sending || answer !== null}
          onClick={() => void pick(i)}
        >
          <span>
            {option.label}
            {option.detail && <small>{option.detail}</small>}
          </span>
          {answer === option.label && <span aria-hidden="true">✓</span>}
        </button>
      ))}
      {answer !== null && !known && <small>Answered: {answer}</small>}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

const outcomes = {
  approved: "Allowed once",
  always: "Always allowed",
  denied: "Denied",
  expired: "Expired",
};
export function ApprovalCard({
  approval,
  canAnswer,
  onAnswer,
}: {
  approval: Approval;
  canAnswer: boolean;
  onAnswer: (allow: boolean) => Promise<unknown>;
}) {
  const [sent, setSent] = useState<"approved" | "denied" | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const status = approval.status === "pending" && sent ? sent : approval.status;
  async function answer(allow: boolean) {
    setError("");
    setSending(true);
    try {
      await onAnswer(allow);
      setSent(allow ? "approved" : "denied");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t send this answer.");
    } finally {
      setSending(false);
    }
  }
  return (
    <div
      className="grok-bot-approval"
      role="group"
      aria-label={"Approval: " + approval.summary}
      aria-busy={sending}
    >
      <small>{approval.source}</small>
      <strong>{approval.summary}</strong>
      {approval.caution && <p>{approval.caution}</p>}
      {approval.reason && <small>{approval.reason}</small>}
      <details>
        <summary>Full request</summary>
        <pre>{approval.request}</pre>
      </details>
      {status !== "pending" ? (
        <small data-outcome={status}>
          {status ? outcomes[status] : "Status unavailable"}
        </small>
      ) : canAnswer ? (
        <div className="grok-bot-buttons">
          <button
            type="button"
            disabled={sending}
            onClick={() => void answer(true)}
          >
            Allow once
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={() => void answer(false)}
          >
            Don’t allow
          </button>
        </div>
      ) : (
        <small>Waiting for the bot’s owner</small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
function LinkedApproval({
  threadId,
  messageId,
  approval,
}: {
  threadId: string;
  messageId: string;
  approval: Approval;
}) {
  const service = useService(GrokBot);
  const owner = useObserve(service.status());
  return (
    <ApprovalCard
      approval={approval}
      canAnswer={owner.data?.connected ?? false}
      onAnswer={(allow) =>
        service.answerApproval(threadId, { messageId, allow })
      }
    />
  );
}

function Extras({ threadId, media }: { threadId: string; media: Attachments }) {
  const service = useService(GrokBot);
  return (
    <>
      {media.files.length > 0 && (
        <div className="grok-bot-files">
          {media.files.map((file) => {
            const query = new URLSearchParams({
              thread: threadId,
              message: media.messageId,
              file: file.id,
            });
            return (
              <File
                key={file.id}
                file={file}
                src={"/api/v1/plugins/bb--grok-bot/http/attachment?" + query}
              />
            );
          })}
        </div>
      )}
      {media.approval && (
        <LinkedApproval
          threadId={threadId}
          messageId={media.messageId}
          approval={media.approval}
        />
      )}
      {media.picker && (
        <Options
          picker={media.picker}
          onPick={(selection) =>
            service.choose(threadId, { messageId: media.messageId, selection })
          }
        />
      )}
    </>
  );
}

function together(
  message: AgentMessageSummary,
  neighbor: AgentMessageSummary | null,
) {
  return (
    neighbor?.role === "assistant" &&
    Math.abs(message.createdAt - neighbor.createdAt) < 30 * 60 * 1000
  );
}

export function ChatMessage({
  threadId,
  messageSeq,
  message,
  previousMessage,
  nextMessage,
  content,
  actions,
}: AgentMessageProps) {
  const { data } = useObserve(useService(GrokBot).attachments(threadId));
  const media = data?.[messageSeq];
  const [arriving] = useState(() => Date.now() - message.createdAt < 3000);
  if (message.role === "user")
    return (
      <>
        <div
          className="grok-bot-bubble text-sm leading-relaxed text-foreground"
          data-mine
          data-arriving={arriving || undefined}
        >
          {media ? (
            <>
              {media.caption}
              <Extras threadId={threadId} media={media} />
            </>
          ) : (
            content
          )}
        </div>
        <div className="grok-bot-chat-mine-actions">{actions}</div>
      </>
    );
  return (
    <div
      className="grok-bot-chat"
      data-arriving={arriving || undefined}
      data-follows={together(message, previousMessage) || undefined}
      data-continues={together(message, nextMessage) || undefined}
    >
      <div className="grok-bot-bubble">
        {media ? (
          <>
            {media.caption && <Ui.Markdown content={media.caption} />}
            <Extras threadId={threadId} media={media} />
          </>
        ) : (
          content
        )}
      </div>
      <div className="grok-bot-chat-actions">{actions}</div>
    </div>
  );
}
