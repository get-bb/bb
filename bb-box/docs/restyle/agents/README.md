# The restyle, phase 2c: Agents

Agents' screens after phase 2c of the restyle ([restyle.md](../../restyle.md)), beside the
mockups they follow (`mock-agents-*` in `spikes/bb-look-opus/shots`, on the branch
`bb-box-bb-look-opus`), light and dark, at 1440 by 900 in Chromium.
`apps/agents/test/restyle-shots.ts` wrote them: it starts the platform with Agents (on the echo
model, with written-out replies) and Machines, and seeds it as the mockups are: two people,
threads over several days in every state, tool calls, code and a plan, archived and settled
threads, and a snoozed one.

Settled and snoozed threads have no section of their own in the one-line list (the owner's
call): a settled thread is in Archived at the foot, counted with the archived and marked
"Settled" at its end, and stays settled as before (it comes back when something new happens
in it); a snoozed one is out of the list until it wakes, then is in its day again. Settings'
Archive lists the archived alone, as before. With cards (General, Threads) the list keeps its
Snoozed and Settled sections and their drag and drop.

For a person to look around, `apps/agents/test/restyle-preview.ts` runs the platform with the
shell's sample content (`platform/test/restyle-seed.ts`) and Agents' together, and keeps it
running; sign in as ada@example.com with "correct horse".

    pnpm build
    cd apps/agents && BB_BOX_TEST_PORT=21100 node --experimental-transform-types test/restyle-shots.ts ../../docs/restyle/agents

## A thread

| Mockup                                                                                                                                                       | Agents                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| ![A thread, light, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-thread-light.png?raw=true) | ![A thread, light](agents-thread-light.png) |
| ![A thread, dark, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-thread-dark.png?raw=true)   | ![A thread, dark](agents-thread-dark.png)   |

## A thread, with Archived open

| Mockup                                                                                                                                                                             | Agents                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| ![A thread, with Archived open, light, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-archived-light.png?raw=true) | ![A thread, with Archived open, light](agents-archived-light.png) |
| ![A thread, with Archived open, dark, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-archived-dark.png?raw=true)   | ![A thread, with Archived open, dark](agents-archived-dark.png)   |

## A new thread

| Mockup                                                                                                                                                        | Agents                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| ![A new thread, light, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-new-light.png?raw=true) | ![A new thread, light](agents-new-light.png) |
| ![A new thread, dark, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-new-dark.png?raw=true)   | ![A new thread, dark](agents-new-dark.png)   |

## Agents' settings

| Mockup                                                                                                                                                                 | Agents                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| ![Agents' settings, light, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-settings-light.png?raw=true) | ![Agents' settings, light](agents-settings-light.png) |
| ![Agents' settings, dark, the mockup](https://github.com/get-bb/bb/blob/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus/shots/mock-agents-settings-dark.png?raw=true)   | ![Agents' settings, dark](agents-settings-dark.png)   |

## Where it differs from the mockups

- **The thread's work is folded.** A finished turn's tool calls are one row ("Edited
  bbTheme.ts, ran 1 command"), as Agents has always drawn them, where the mockup lists each
  call on a row of its own.
- **No microphone, no "Accept edits".** Agents has no dictation and no per-thread permission
  mode (what an agent may do is the workspace's rules, in Tools), so the composer offers
  neither. The line under a thread's composer says the computer and the folder it works on,
  and does not choose them: a thread's computer is chosen by its first message.
- **A new thread keeps its heading.** "What should we work on?" over the composer, in the
  middle of the view, where the mockup has the composer at the top and no heading.
- **The settings are Agents' own pages**, not the mockup's four sections: Models and
  sign-ins opens first, with the default model and, new, the default reasoning; then General,
  Appearance, Keybindings, Archive and the You and Workspace pages. Their header names the
  page, as BB's settings do.
- **A sidebar row says more than the mockup's.** A thread that is not yours carries its
  owner's initials, and one with something unread is in bold.
- **The data is the seed's**: "Ada Lovelace's workspace", the echo model where the mockup has
  Claude Opus, and the server's computer's home folder.
