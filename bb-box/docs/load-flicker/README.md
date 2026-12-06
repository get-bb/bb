# Page loads: before and after

What a person saw between the first paint and a settled page, on `main` before "bb box: no
flicker on page load" and after it. Each sheet is every frame Chromium painted that differs from
the one before, with its time since the navigation began; each GIF plays them at their times.

Recorded by `platform/test/load-filmstrip.ts` (a screencast of every painted frame, with the
layout shifts) and drawn by `platform/test/filmstrip.py`, against the restyle preview
(`apps/agents/test/restyle-preview.ts`), at 1440 by 900, with `--slow`: the CPU four times
slower, 40 ms of latency and 20 Mbit/s, so that what lasts a frame on a fast machine lasts long
enough to be seen. The regression test is `apps/agents/test/load-flicker.test.ts`.

| Scene                                        | Before                                                                                             | After                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| An Agents thread's address, reloaded (light) | [sheet](agents-thread-reload-light-before.png), [GIF](agents-thread-reload-light-before.gif)       | [sheet](agents-thread-reload-light-after.png), [GIF](agents-thread-reload-light-after.gif)       |
| The same, dark                               | [sheet](agents-thread-reload-dark-before.png), [GIF](agents-thread-reload-dark-before.gif)         | [sheet](agents-thread-reload-dark-after.png), [GIF](agents-thread-reload-dark-after.gif)         |
| The same, light, not slowed                  | [sheet](agents-thread-reload-light-fast-before.png)                                                | [sheet](agents-thread-reload-light-fast-after.png)                                               |
| Home, opened (light)                         | [sheet](home-cold-light-before.png), [GIF](home-cold-light-before.gif)                             | [sheet](home-cold-light-after.png), [GIF](home-cold-light-after.gif)                             |
| Home, opened (dark)                          | [sheet](home-cold-dark-before.png), [GIF](home-cold-dark-before.gif)                               | [sheet](home-cold-dark-after.png), [GIF](home-cold-dark-after.gif)                               |
| Machines                                     | [sheet](machines-light-before.png), [GIF](machines-light-before.gif)                               | [sheet](machines-light-after.png), [GIF](machines-light-after.gif)                               |
| Settings, Members                            | [sheet](settings-light-before.png), [GIF](settings-light-before.gif)                               | [sheet](settings-light-after.png), [GIF](settings-light-after.gif)                               |
| Machines, then Agents from the rail          | [sheet](rail-machines-to-agents-light-before.png), [GIF](rail-machines-to-agents-light-before.gif) | [sheet](rail-machines-to-agents-light-after.png), [GIF](rail-machines-to-agents-light-after.gif) |

## Dark chosen, the system light

Someone who wants bb box dark on a device that is light. Before "bb box: the shell owns
Appearance" the only dark there was Agents' own Appearance (recorded with Agents' mode kept dark):
the shell and Machines stayed light, and Agents drew itself light until it had read its kept
choice, then dark. After it, Dark is chosen in bb box's Settings, Appearance, and every page is
dark from its first paint (`--appearance dark --schemes light`).

| Scene                                | Before                                                                                                   | After                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| An Agents thread's address, reloaded | [sheet](dark-chosen-agents-thread-reload-before.png), [GIF](dark-chosen-agents-thread-reload-before.gif) | [sheet](dark-chosen-agents-thread-reload-after.png), [GIF](dark-chosen-agents-thread-reload-after.gif) |
| Machines                             | [sheet](dark-chosen-machines-before.png), [GIF](dark-chosen-machines-before.gif)                         | [sheet](dark-chosen-machines-after.png), [GIF](dark-chosen-machines-after.gif)                         |
| Home                                 | [sheet](dark-chosen-home-cold-before.png), [GIF](dark-chosen-home-cold-before.gif)                       | [sheet](dark-chosen-home-cold-after.png), [GIF](dark-chosen-home-cold-after.gif)                       |

To record them again, with the preview running (`PREVIEW_PORT=21300 node
--experimental-transform-types test/restyle-preview.ts` in `apps/agents`), in `platform`:

```sh
node --experimental-transform-types test/load-filmstrip.ts http://127.0.0.1:21300 /tmp/fs --slow \
  --email ada@example.com --thread <a thread's id>
for scene in /tmp/fs/*/; do python3 test/filmstrip.py "$scene"; done
```

`filmstrip.py` needs Pillow, and ffmpeg for the GIF and the MP4.

## Switching threads

What a person saw between the thread on screen and the next one in Agents, on `main` before
"bb box: no flicker when switching threads" and after it. Recorded by
`platform/test/switch-filmstrip.ts` through `platform/test/latency-proxy.ts` (50 ms each way, the
socket too: a server a round trip of 100 ms away), with `--slow` (the CPU four times slower)
unless the scene says it is not slowed. Each sheet starts at the click (or Back).

- On `main`, a thread not read yet drew the new thread's header over an empty view with a new
  thread's composer ("Ask anything"), then "Loading messages...", then the thread. After, the
  thread on screen stays until the next one is read (at most a second), then the next is drawn
  whole.
- On `main`, a thread opened again said "Syncing messages..." a moment after it was drawn, for
  as long as its socket took to catch up: a line over the composer that pushed the messages up
  and let them fall back. It shows here on Back and Forward to the thread that is working; over a
  slower server it shows on every switch (the test reads a thread's state 600 ms late). After,
  only a page that lost the server says it.
- On `main`, a new thread, then a thread: an empty view, then the messages, then the thread's
  place under the composer, "Syncing messages..." and the messages scrolled. After, the new
  thread stays until the thread is drawn, its place's line kept.
- Switching between two threads both read, and to a long thread, were one step at this latency
  before and are after (recorded to show they stay so).

| Scene                                           | Before                                                                                       | After                                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A thread not read yet (light)                   | [sheet](switch-cold-light-before.png), [GIF](switch-cold-light-before.gif)                   | [sheet](switch-cold-light-after.png), [GIF](switch-cold-light-after.gif)                   |
| The same, dark                                  | [sheet](switch-cold-dark-before.png), [GIF](switch-cold-dark-before.gif)                     | [sheet](switch-cold-dark-after.png), [GIF](switch-cold-dark-after.gif)                     |
| The same, light, not slowed                     | [sheet](switch-cold-light-fast-before.png)                                                   | [sheet](switch-cold-light-fast-after.png)                                                  |
| A new thread, then the thread before it (light) | [sheet](switch-new-then-back-light-before.png), [GIF](switch-new-then-back-light-before.gif) | [sheet](switch-new-then-back-light-after.png), [GIF](switch-new-then-back-light-after.gif) |
| The same, dark                                  | [sheet](switch-new-then-back-dark-before.png), [GIF](switch-new-then-back-dark-before.gif)   | [sheet](switch-new-then-back-dark-after.png), [GIF](switch-new-then-back-dark-after.gif)   |
| The same, light, not slowed                     | [sheet](switch-new-then-back-light-fast-before.png)                                          | [sheet](switch-new-then-back-light-fast-after.png)                                         |
| Back, then Forward (light)                      | [sheet](switch-back-forward-light-before.png), [GIF](switch-back-forward-light-before.gif)   | [sheet](switch-back-forward-light-after.png), [GIF](switch-back-forward-light-after.gif)   |
| The same, dark                                  | [sheet](switch-back-forward-dark-before.png), [GIF](switch-back-forward-dark-before.gif)     | [sheet](switch-back-forward-dark-after.png), [GIF](switch-back-forward-dark-after.gif)     |
| The same, light, not slowed                     | [sheet](switch-back-forward-light-fast-before.png)                                           | [sheet](switch-back-forward-light-fast-after.png)                                          |
| A thread read a moment ago (light)              | [sheet](switch-loaded-light-before.png), [GIF](switch-loaded-light-before.gif)               | [sheet](switch-loaded-light-after.png), [GIF](switch-loaded-light-after.gif)               |
| The same, dark                                  | [sheet](switch-loaded-dark-before.png), [GIF](switch-loaded-dark-before.gif)                 | [sheet](switch-loaded-dark-after.png), [GIF](switch-loaded-dark-after.gif)                 |
| The same, light, not slowed                     | [sheet](switch-loaded-light-fast-before.png)                                                 | [sheet](switch-loaded-light-fast-after.png)                                                |
| A long thread (light)                           | [sheet](switch-long-light-before.png), [GIF](switch-long-light-before.gif)                   | [sheet](switch-long-light-after.png), [GIF](switch-long-light-after.gif)                   |
| The same, dark                                  | [sheet](switch-long-dark-before.png), [GIF](switch-long-dark-before.gif)                     | [sheet](switch-long-dark-after.png), [GIF](switch-long-dark-after.gif)                     |
| The same, light, not slowed                     | [sheet](switch-long-light-fast-before.png)                                                   | [sheet](switch-long-light-fast-after.png)                                                  |

To record them again: the restyle preview told it is at the proxy's address, the proxy, a long
thread, then the scenes (in `bb-box`):

```sh
(cd apps/agents && PREVIEW_PORT=21300 PREVIEW_URL=http://127.0.0.1:21400 \
  node --experimental-transform-types test/restyle-preview.ts) &
node --experimental-transform-types platform/test/latency-proxy.ts 21400 21300 50 &
LONG=$(node --experimental-transform-types apps/agents/test/seed-long-thread.ts http://127.0.0.1:21400)
cd platform
node --experimental-transform-types test/switch-filmstrip.ts http://127.0.0.1:21400 /tmp/sw --slow \
  --thread <the preview's open thread> --long $LONG
for scene in /tmp/sw/*/; do python3 test/filmstrip.py "$scene"; done
```

The regression tests are "switching threads" in `apps/agents/test/load-flicker.test.ts`.
