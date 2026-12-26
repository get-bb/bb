---
name: agent-annotations
description: "Explains element annotations made in desktop Browser tabs and updates the saved comment on one. Use when a prompt contains a numbered page annotation, when asked to change an annotation's comment, or when the user asks how to annotate an element on a page."
---

# Agent annotations

The user picks an element in a desktop Browser tab, writes a comment, and adds
it to a prompt. The mention in the prompt carries a stable annotation number and
the element's description.

## Update a saved comment

Write the annotation ID and the new comment (nonblank, at most 4,000 characters)
to a JSON file, then call the plugin:

```json
{ "id": "annotation-id", "comment": "Make this button green" }
```

```sh
bb plugin rpc call agent-annotations update --input-file annotation-update.json --json
```

- An unknown ID or invalid comment fails. It never creates a record.
- The update changes what later prompts resolve. Messages already sent keep the
  old text, and a pin on an open page keeps its local comment until it is edited
  again.
- Plugins can call the same method on the `AgentAnnotations` service.

Creating an annotation needs the user to pick the element in the app.

## How the user annotates

1. Turn on Agent Annotations in Settings → Installed plugins.
2. In a desktop Browser tab, choose **Annotate elements**, select an element,
   write a comment, and add it to the prompt.
3. Click a numbered pin to edit it, even when selection mode is off. Save or
   Ctrl/Cmd+Enter keeps the edit; Cancel or Escape discards it. Delete removes
   the pin and its reference from the unsent prompt.

Pins clear when the message is sent or queued, and when the page navigates or
reloads. A failed send keeps them. Records stay available to messages already
sent.
