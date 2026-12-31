---
kind: instruction
title: bb Guide People
summary: Sharing one bb with other people, their roles, invites and private threads.
intent: Teach agents and users how several people use one bb, and what an agent may do in a shared thread.
editingNotes: Keep roles, places and commands in step with apps/cli/src/commands/people.ts and the rules in apps/server/src/services/access.
---
People

Several people can use one bb. The one it belongs to is its owner. Everyone else
sees and does only what they were given. What someone can't see looks as if it
weren't there.

Sharing is off until the owner turns it on:

  bb settings experiment sharing true
  bb access require-sign-in on

Without Require sign-in, everyone who can reach a bb is its owner. While other
people use the bb, it can't be turned off.

## Roles

  viewer   reads threads, their diffs and files in thread storage
  editor   also writes to agents, answers their questions, starts threads, and
           uses terminals and files
  admin    also shares, deletes and changes settings of the place

An Editor's agents run commands on the machine of the thread. Give that role only
to people you would let use that machine.

A role counts for a thread and its child threads, for a project and its threads, or
for the whole bb. The nearest one decides: a role on a thread comes before one on its
project. Whoever starts a thread in a project is its Admin while they can see the
project. A thread outside projects belongs to whoever started it.

A private thread or project is seen only by people who were given it, whoever
started it, and Admins of the whole bb.

## Machines

A machine of the owner is shared unless the owner turns that off: whoever is an Editor
of a project or of the whole bb can start threads on it. While it is shared, its own key no longer counts as its
owner, because somebody else's agent could use it. Agents in threads are not affected. A
`bb` in a plain terminal on it answers "machine_key_limited" until you sign it in with
`bb access login` or stop sharing the machine.

Someone who was given only a thread can use no machine, and then neither can the agents
there. So a shared thread has one list of machines, for everyone: each Editor and Admin of
the thread can run any command on them, by asking its agents. Choose them with
`bb people machines`, or in the Share dialog. They count for the agents of that thread and
of the threads under it, and only while the machine is shared. Nobody can use them
elsewhere because of it. The Share dialog starts with the machines the thread has used.

People can add a machine of their own, with Add a machine in Settings or with
`bb machine create --provider manual`. It starts out not shared: only they, the owner and
Admins of the whole bb can use it. Work there uses that machine's own provider sign-ins. An
Editor can add the folder of a project on their own machine with `bb project source add`.

## From anywhere, with bb connect

When this bb is on bb connect, invite links start with its getbb.app address. Whoever
opens one signs in to a bb account first, and then joins. The bb is then under Shared
with you on their dashboard, and in the desktop and phone apps. Only accounts of people
who are here get through, and removing someone closes it for them at once. Ports of a
machine shared with `bb connect expose` stay the owner's alone.

## Commands

A place is `--thread <id>`, `--project <id>`, or the whole bb when you give neither.

- `bb people list [--all]` lists who uses this bb. `bb people me` says who you are.
- `bb people invite --role <role> [--thread <id> | --project <id>] [--for <name>]
  [--uses <count>] [--days <count>] [--url <origin>]` makes a link that lets someone in.
  It works once and for 7 days unless you say otherwise. bb shows it only now. Only
  the owner and Admins of the whole bb can invite.
- `bb people invites` lists the open ones, and `bb people revoke-invite <id>` takes one back.
- `bb people join <link> --name <name>` joins from a terminal and signs that CLI in.
  In a browser, open the link.
- `bb people access [--thread <id> | --project <id>]` shows who can reach a place and why.
- `bb people give <person> <viewer|editor|admin|none> [--thread <id> | --project <id>]`
  gives a role to someone who is here already, by name or ID.
- `bb people machines [<name-or-id>... | none] --thread <id>` chooses the machines of a
  shared thread, in place of those it had. Whoever joins later can use them too. Without
  names it shows them. You can only choose machines that are yours to share.
- `bb people private <on|off> --thread <id>` hides a thread, or a project with `--project`.
- `bb people rename <name> [--person <person>]` and `bb people remove <person>`.
  Removing signs out all their devices. Their threads and messages stay.
- `bb people questions [--mine]` lists what agents wait for: questions and approvals, and
  whose message each one is about.
- `bb people here` shows who has bb open now. `bb people log` shows who gave whom access.
- `bb people say <text> --thread <id>` posts in the thread’s Chat tab.
  Read the latest messages with `bb plugin call bb--share room --id <id>`.
  Only people with access can read the chat. Editors and Admins can post.
  Messages and images never go to the agent. To send images, use
  `bb plugin call bb--share sendMessage --input-file message.json` with
  `{"threadId":"thr_123","text":"","images":[{"name":"chart.png","content":"<base64>"}]}`.
  Use raw base64, not a data URL. The same input works with the SDK's
  `plugins.callService`. Use `bb plugin call bb--share image --input '{"threadId":"thr_123","id":1}'`
  to read an image by its ID in the room response.
- `bb people shared` lists the machines and plugins, and whether others can use them.
- `bb people share-machine <host-id> [on|off] [--limit <mode>]` lets others start threads on
  a machine. The limit (accept-edits, auto, full or none) is the most that agents may do there
  in threads that other people write in. An Editor can still open a terminal.
- `bb people share-plugin <plugin-id> <everyone|owner>` chooses who can use a plugin.
  With `everyone`, its author's own rules still decide what each person may do.

All of them take `--json`.

## Agents in shared threads

An agent works for everyone who can write to its thread. So it reaches only what all
of them can reach, and commands about anything else answer "not found" or "access
denied". The machines chosen for the thread count as reached by everyone there. Things that belong to one person, such as their saved prompts and memories,
are out of its reach in a thread where several people write.

Before you share something for the user, tell them who gets access and to what, and
wait for their answer. Never put an invite link in a file, a commit or a message to
somebody else than the person who asked for it.

Secrets, plugins, updates, server settings and provider sign-ins are for the owner
alone.
