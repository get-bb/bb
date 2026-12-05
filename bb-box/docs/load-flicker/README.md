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
