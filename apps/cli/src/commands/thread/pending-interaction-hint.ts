import type { ThreadPendingInteractionRef } from "@bb/server-contract";

const KIND_LABEL: Record<ThreadPendingInteractionRef["kind"], string> = {
  approval: "approval",
  plugin: "plugin form",
  plugin_request: "provider request",
  user_question: "user question",
};

export function describePendingInteraction(
  ref: ThreadPendingInteractionRef,
): string {
  return `${KIND_LABEL[ref.kind]} ${ref.id}`;
}

export function describePendingInteractionAnswer(
  threadId: string,
  ref: ThreadPendingInteractionRef,
): string {
  const target = `${ref.id} ${threadId}`;
  const show = `Read it with \`bb thread interactions show ${target}\``;
  switch (ref.kind) {
    case "user_question":
      return `${show}, then answer it with \`bb thread interactions answer ${target} --choice <questionId>=<option value>\` (or \`--text <questionId>=<text>\`), or ask the user.`;
    case "approval":
      return `${show}. Ask the user to decide it in bb; only if they delegated the decision to you, use \`bb thread interactions approve|grant|deny ${target}\`.`;
    case "plugin_request":
    case "plugin":
      return `${show}, then answer it with \`bb thread interactions respond ${target} --value '<json>'\`, or ask the user.`;
  }
}
