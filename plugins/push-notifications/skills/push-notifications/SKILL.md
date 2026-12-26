---
name: push-notifications
description: "Sends bb notifications to the user's phone, browser, or desktop, and controls which threads and devices notify. Use when asked to notify or ping the user, to mute or change alerts for a thread, to register or remove a device, or to find out why a notification didn't arrive."
---

# Push notifications

bb notifies when a thread asks a question, finishes a turn, or stops on an
error. You can send your own through the same channels.

## Send one

```sh
bb push-notifications send --title <text> [--body <text>] [--thread <thread>] [--json]
```

It goes to every enabled channel and prints the ones it reached. The title is
cut at 80 characters and the body at 180. A click opens the `--thread` thread,
or bb. Thread levels don't apply. It fails with `not_delivered` when no channel
received it and `thread_not_found` for an unknown thread.

## Change what a thread sends

```sh
bb push-notifications thread <thread> [--level inherit|all|input-only|muted]
bb plugin config push-notifications set defaultLevel <all|input-only|muted>
bb plugin config push-notifications set childLevel <inherit|all|input-only|muted>
```

- `all` includes finished turns, `input-only` covers questions, approvals, and
  errors, and `muted` sends nothing.
- A thread uses its own level, else `childLevel` if it has a parent (default
  `input-only`; `inherit` follows `defaultLevel`), else `defaultLevel` (default
  `all`). Every ancestor's own level also caps its child threads.
- Without `--level` the command prints the resolved level and where it comes
  from.

## Channels and devices

```sh
bb push-notifications status [--json]
bb push-notifications list [--json]
bb push-notifications add --token <expo-push-token> --platform <ios|android> --label <device-name> [--json]
bb push-notifications remove <id> [--json]
bb plugin config push-notifications set <mobileEnabled|webEnabled|desktopEnabled|activeDeviceFirst> <true|false>
```

Read `status` first, and change only the channel or device the user named.

- The three channels are on by default. `bb plugin disable push-notifications`
  stops everything.
- `add` with a known token updates that device. `list` shows only the end of a
  token.
- `activeDeviceFirst` (off by default) notifies the device used in the last two
  minutes, and the others 90 seconds later if the thread is still unread and its
  level still allows it. A browser or desktop app counts only with notification
  permission, and must confirm within 5 seconds. With no device in use, every
  channel is notified at once. `status` lists devices in use as
  `activeChannels`.
- `expoPushUrl` sets another push service address.

## When one doesn't arrive

1. Check `status`: is the channel on, and is the device listed?
2. **Mobile** works while the app is closed. bb removes a device once Expo
   reports its token gone, which can take 15 to 20 minutes. A reinstalled
   Android app has to register again.
3. **Web and desktop** arrive only while a bb tab or window is open. Each
   browser grants permission separately, by a click in the plugin's settings.
4. `bb push-notifications test <web|desktop>` sends to every connected client
   with permission. Success means it was sent; the operating system can still
   hide it.

Reading a thread on any client clears its notifications on the others.

Read [references/plugin-api.md](references/plugin-api.md) to send notifications
or change levels from a plugin.
