---
kind: prompt
title: Sent message rejected
summary: Tells a thread that a message it sent to another thread was recorded as sent, but the other agent never confirmed it.
intent: Let the sending agent find out that its message may not have arrived, so it does not report it as delivered.
editingNotes: Keep the thread mention first. Do not say the message was lost; bb cannot always know. Keep the check-first line, because repeating a message the agent did read makes it act twice.
variables:
  messageExcerpt: The start of the message that was sent.
  reason: Why bb recorded the message as rejected.
  threadMention: Serialized thread mention token, e.g. '@thread:thr_abc123'.
---
[bb system]

{{threadMention}} did not confirm a message you sent, so its agent may not have read it.
Message: {{messageExcerpt}}
Reason: {{reason}}

If the message still matters, check that thread first, then send it again.
