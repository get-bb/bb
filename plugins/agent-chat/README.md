# Agent Chat

The chat look that Bots, Dots and Grok Bot share. It has no screen or settings of
its own. Those three plugins start only while it is on.

Its contract, `bb-plugin-bb--agent-chat/contract`, has one service, `AgentChat`:

| Component   | Draws                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `Message`   | One message with its actions. `children` go in the bubble, and `below` goes under it, for cards     |
| `Working`   | The agent's `portrait` and what it is doing. Without a `label` it says "Thinking"                   |
| `Files`     | Images and downloads. `unavailable` is the note for an image that can't load, instead of a download |
| `Options`   | Answers to a question. Leave out `onPick` when it can't be answered here                            |
| `Reactions` | Emoji reactions to a message. Leave it out when there are none, so that bb adds no space            |

Add `AgentChat` to `inject`, and use the components from the contract:

```tsx
function ChatMessage({ content, ...message }: AgentMessageProps) {
  return <AgentChat.Message {...message}>{content}</AgentChat.Message>;
}
```

People's messages are tinted with the theme's `--timeline-accent`, and replies use
its soft grey, `--surface-recessed-solid`. Replies sent within 30 minutes of each
other on the same day join up.

Anything only one of the plugins has, such as Grok Bot's approvals or Dots'
articles, stays in that plugin. The contract is for bb's own plugins, so it isn't
in `@get-bb/plugins`.
