import { useState } from "react";
import { Ui } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import type { AgentMessageProps } from "@get-bb/plugin/ui";
import { AgentChat } from "bb-plugin-bb--agent-chat/contract";
import { GrokBot, type Approval, type Attachments } from "../contract";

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
  const { approval, picker, messageId } = media;
  const selected =
    picker?.options.findIndex((option) => option.label === picker.answer) ?? -1;
  return (
    <>
      <AgentChat.Files
        unavailable="Open it in Grok Bot."
        files={media.files.map((file) => ({
          ...file,
          src:
            "/api/v1/plugins/bb--grok-bot/http/attachment?" +
            new URLSearchParams({
              thread: threadId,
              message: messageId,
              file: file.id,
            }),
        }))}
      />
      {approval && (
        <LinkedApproval
          threadId={threadId}
          messageId={messageId}
          approval={approval}
        />
      )}
      {picker && (
        <AgentChat.Options
          options={picker.options}
          selected={selected < 0 ? null : selected}
          answer={picker.answer}
          onPick={
            picker.open
              ? (selection) =>
                  service.choose(threadId, { messageId, selection })
              : undefined
          }
        />
      )}
    </>
  );
}

export function ChatMessage({
  threadId,
  messageSeq,
  content,
  ...message
}: AgentMessageProps) {
  const { data } = useObserve(useService(GrokBot).attachments(threadId));
  const media = data?.[messageSeq];
  return (
    <AgentChat.Message {...message}>
      {media ? (
        <div className="grid grid-cols-1 gap-2">
          {media.caption &&
            (message.message.role === "user" ? (
              <div>{media.caption}</div>
            ) : (
              <Ui.Markdown content={media.caption} />
            ))}
          <Extras threadId={threadId} media={media} />
        </div>
      ) : (
        content
      )}
    </AgentChat.Message>
  );
}
