Use one bb with other people.

## What you get

- **Share…** in a thread's menu, and **Share this thread** and **Share this project** in the command palette. Give someone who is here a role, or make an invite link for someone new.
- **Settings → People** with everyone who uses this bb, their roles, open invites, which projects, machines and plugins they can use, and a list of every change.
- The names of the people who have the same thread open, in its header and in the thread list.

It works while the **Sharing** experiment is on (Settings → Experiments) and needs **Require sign-in** (Settings → Devices).

## Thread chat

Click **Chat** in the thread header to toggle the Chat tab in the right panel.
Each thread has a separate room for its members. Viewers can read it; Editors
and Admins can post. Anyone who gains access to a thread can read its history.
Enter sends a message, and Shift+Enter adds a line.

Use the paperclip, paste, or drop images into Chat. Remove a preview with ×,
or send the images with or without a caption. Click a sent image to enlarge it.
A message can include up to four PNG, JPEG, GIF or WebP images (10 MB combined,
up to 50 megapixels each). Only people with access to the room can open them.

Chat never runs the agent, adds context to a prompt or changes the agent timeline.
The Share plugin stores messages separately and deletes them with the thread.
You can also post as a person with `bb people say "Looks good" --thread thr_123`.

## The three roles

| Role   | Can do                                                                    |
| ------ | ------------------------------------------------------------------------- |
| Viewer | Read threads, their files and diffs                                       |
| Editor | Also write to agents, answer their questions, start threads, run commands |
| Admin  | Also share, change settings, archive and delete                           |

A role on this bb counts in every project, a role in a project counts in its threads, and a role on a thread counts for the threads under it. The nearest one decides. A private thread or project is only for the people who were added to it, and for Admins of this bb.

Editors and Admins make agents run commands on your machines, with everything those machines can reach. Invite people you would give a shell.

A shared thread has one list of machines, for everyone in it. Each Editor and Admin there can run any command on them, through the agents, and so can whoever joins later. The list starts with the machines the thread has used. Change it in the Share dialog.

## From the terminal

```bash
bb people invite --thread thr_a --role editor --for Sam
bb people machines bee --thread thr_a
bb people access --thread thr_a
```

Run `bb guide people` for all commands.
