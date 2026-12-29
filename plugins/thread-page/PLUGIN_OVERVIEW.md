The parts around a conversation on a thread's page.

## What you get

- The Info tab in the side panel: the thread's parent, project, environment, machine and folder, its child threads, its forks and its files.
- What a thread belongs to and which threads it started, above the composer and in the thread's card.
- The time of a message, next to its actions.

## How it works

Every part is an entry in a slot that any plugin can fill, such as `ctx.threadsView.infoRow` and `ctx.threadsView.contextItem`. So what you add goes between these parts, and is drawn in the same way.

bb still draws the conversation, the composer and the frame of the Info tab. With this plugin off, a thread opens without the parts above. Sections that you folded stay folded when you turn it on again.
