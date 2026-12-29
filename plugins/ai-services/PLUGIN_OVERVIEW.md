Decides which AI service writes thread titles and commit messages, and which one turns speech into text.

## What you get

- A choice for each task in Settings → AI services: Automatic, one service, or off.
- Automatic tries bb cloud first, then the other services that can do the task, in order of plugin ID and service ID. It skips a service that is not ready.
- A test for titles and commit messages that shows the reply and how long it took.

The services themselves come from other plugins, such as bb cloud, Codex, or one that you install.

## How it works

bb and other plugins ask this plugin for a title, a commit message, or a transcript. It sends the request to the chosen service and stops waiting after 8 seconds, or 70 seconds for voice. Without a reply, bb names a thread from its first message and uses a standard commit message. Turning this plugin off does the same for every task, and hides the microphone.

## For agents

`bb settings ai-services`, `bb settings ai-services set <task> <service>`, and `bb settings ai-services test <task>`. `bb voice transcribe <file>` tests voice input.
