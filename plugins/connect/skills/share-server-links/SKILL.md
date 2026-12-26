---
name: share-server-links
description: "Gives the user a remotely reachable URL for a local HTTP server through bb connect, and manages port shares and remote access. Use after starting a dev server, preview, or report the user should open, when a localhost link doesn't work for them, or when asked to share, list, or revoke ports or turn remote access on or off."
---

# Share local server links

A localhost URL only works on the machine running the server. When the user
should open a server you started, give them a bb connect share URL.

1. Run `bb connect status --json`.
   - `paired: false`: give the localhost URL and say remote URLs work once this
     bb is signed in (`bb account login`).
   - `enabled: false`: the user turned remote access off. Give the localhost URL
     and mention `bb connect on`.
   - Don't sign in or turn it on unless the user asks.
2. Run `bb connect expose <port>` from the thread that started the server. It
   prints the share URL for that thread's machine.
3. Give the user that URL as a Markdown link. It opens for people signed in to
   the owner's getbb.app account; it is not public.
4. When the server stops, run `bb connect unexpose <port>`.

## Which machine

A thread with an environment uses its own machine. A thread without one must
pass `--host <name-or-id>` to `expose`, `unexpose`, `shares`, and
`unexpose-all`. Outside a thread the default is the machine running the bb
server.

If a machine was not enrolled through Connect, `expose` fails and says to remove
and re-add it in Settings → Machines.

## Manage shares

```sh
bb connect shares [--host <name-or-id>]
bb connect unexpose-all [--host <name-or-id>] [--json]
```

`unexpose-all` revokes every share on one machine, even an unavailable one, and
keeps its pairing. If some fail, it reports partial progress; run it again.
Settings has **Revoke all** per machine. Another plugin calls
`unexposeAll({ hostId })` on the `Connect` service and gets
`{ removed: number }`.

Share addresses look like `https://<machine-label>--<port>.<base-domain>`; the
server machine uses the server's label.

## Remote access

- `bb connect off` and `on` switch remote access and keep the account signed in.
  They set the `remoteAccess` setting of the `connect` plugin.
- `bb connect --code <code>` pairs like `bb account login --code`, and turns
  remote access back on. `--server` accepts only `https://<handle>.getbb.app` or
  `https://<handle>.vibecodethis.site`.
- Sign-in and sign-out belong to the `bb-account` skill.

bb tells agents about remote access while remote use is active or recent. Turn
that message off with
`bb plugin config connect set sendRemoteInstructions false`. Sharing still
works, and the change applies when a session's instructions are next assembled.
