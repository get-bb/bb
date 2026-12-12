---
kind: prompt
title: Child thread needs attention
summary: Notifies a parent thread that one of its child threads is blocked on a pending interaction, and how that interaction is answered.
intent: Tell the parent thread exactly how the blocker is cleared. A message sent to the child cannot clear a question, approval or provider request, because the child's turn is paused on it, so the parent must answer the interaction itself or ask the user.
editingNotes: Exactly one of the per-kind sections renders. Keep the sentence that a message will not reach a paused turn. For approvals, do not imply the parent may approve or deny on the user's behalf; it may decide only when the user has delegated that decision. Commands and SDK calls are filled in by the server with the real ids.
variables:
  blockerSummary: What the child is blocked on, including the interaction id and, for questions, each question id with its option values.
  threadMention: Serialized thread mention token, e.g. '@thread:thr_abc123'.
  answerCommand?: The bb thread interactions answer command for a user question, with its question ids filled in.
  answerSdkCall?: The threads.interactions.resolve call for a user question.
  approveCommand?: The bb thread interactions command that approves or grants an approval.
  denyCommand?: The bb thread interactions deny command for an approval.
  approveSdkCall?: The threads.interactions.resolve call that approves an approval.
  denySdkCall?: The threads.interactions.resolve call that denies an approval.
  requestRespondCommand?: The bb thread interactions respond command for a request that pauses the child's turn.
  pluginRespondCommand?: The bb thread interactions respond command for a plugin form that does not pause the child's turn.
  respondSdkCall?: The threads.interactions.respond call for a plugin request or form.
  showCommand?: The bb thread interactions show command for the interaction.
---
[bb system]

{{threadMention}} needs help.
{{blockerSummary}}

{{#if answerCommand}}
Its turn is paused until this question is answered. A message sent to the thread will not reach it: bb holds the message and delivers it as a new turn only after the question is answered. If existing context answers the question, answer it yourself, selecting options by value, not label:
`{{answerCommand}}`
SDK: `{{answerSdkCall}}`
Otherwise, ask the user for the missing decision; they can also answer it in bb.
{{/if}}
{{#if approveCommand}}
Its turn is paused until this request is approved or denied. A message sent to the thread will not reach it: bb holds the message until the request is decided. Ask the user to decide; they can approve or deny it in bb. Decide it yourself only if the user has delegated this decision to you:
`{{approveCommand}}`
`{{denyCommand}}`
SDK: `{{approveSdkCall}}`, or to deny: `{{denySdkCall}}`
{{/if}}
{{#if requestRespondCommand}}
Its turn is paused until this request is answered. A message sent to the thread will not reach it: bb holds the message until the request is answered. Read the request with `{{showCommand}}`. If existing context answers it, answer it with a JSON value in the shape the request defines:
`{{requestRespondCommand}}`
SDK: `{{respondSdkCall}}`
Otherwise, ask the user for the missing decision; they can also answer it in bb.
{{/if}}
{{#if pluginRespondCommand}}
The plugin is waiting for this form to be answered. Read it with `{{showCommand}}`. If existing context answers it, answer it with a JSON value in the shape the form defines:
`{{pluginRespondCommand}}`
SDK: `{{respondSdkCall}}`
Otherwise, ask the user for the missing decision; they can also answer it in bb.
{{/if}}
