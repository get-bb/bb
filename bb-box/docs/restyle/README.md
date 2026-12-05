# The restyle, phase 1: before and after

bb box's screens on `main` before phase 1 of the restyle ([restyle.md](../restyle.md)) and
after it, light and dark, at 1440 by 900 in Chromium: `platform/test/restyle-shots.ts` wrote
both, from a clean build of each. Phase 1 changes the theme and `@bb-box/ui`'s pieces, not an
app's layout: the shell's rail, Home, Settings as pages, Machines and Agents' own structure are
phase 2, and the mockups in `spikes/bb-look-opus` (branch `bb-box-bb-look-opus`) are still
the target.

The pieces themselves, all at once (`packages/ui/gallery`, written by its browser test with
`BB_BOX_UI_SHOTS`):

| Light                                   | Dark                                  |
| --------------------------------------- | ------------------------------------- |
| ![The pieces, light](gallery-light.png) | ![The pieces, dark](gallery-dark.png) |

## Agents: a thread

| Before                                                             | After                                                            |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| ![Agents: a thread, light, before](agents-thread-light-before.png) | ![Agents: a thread, light, after](agents-thread-light-after.png) |
| ![Agents: a thread, dark, before](agents-thread-dark-before.png)   | ![Agents: a thread, dark, after](agents-thread-dark-after.png)   |

## Agents: a new thread

| Before                                                              | After                                                             |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| ![Agents: a new thread, light, before](agents-new-light-before.png) | ![Agents: a new thread, light, after](agents-new-light-after.png) |
| ![Agents: a new thread, dark, before](agents-new-dark-before.png)   | ![Agents: a new thread, dark, after](agents-new-dark-after.png)   |

## Machines

| Before                                                | After                                               |
| ----------------------------------------------------- | --------------------------------------------------- |
| ![Machines, light, before](machines-light-before.png) | ![Machines, light, after](machines-light-after.png) |
| ![Machines, dark, before](machines-dark-before.png)   | ![Machines, dark, after](machines-dark-after.png)   |

## Settings

| Before                                                | After                                               |
| ----------------------------------------------------- | --------------------------------------------------- |
| ![Settings, light, before](settings-light-before.png) | ![Settings, light, after](settings-light-after.png) |
| ![Settings, dark, before](settings-dark-before.png)   | ![Settings, dark, after](settings-dark-after.png)   |

## Settings: an invitation link

| Before                                                                           | After                                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| ![Settings: an invitation link, light, before](settings-invite-light-before.png) | ![Settings: an invitation link, light, after](settings-invite-light-after.png) |
| ![Settings: an invitation link, dark, before](settings-invite-dark-before.png)   | ![Settings: an invitation link, dark, after](settings-invite-dark-after.png)   |

## Sign in

| Before                                              | After                                             |
| --------------------------------------------------- | ------------------------------------------------- |
| ![Sign in, light, before](sign-in-light-before.png) | ![Sign in, light, after](sign-in-light-after.png) |
| ![Sign in, dark, before](sign-in-dark-before.png)   | ![Sign in, dark, after](sign-in-dark-after.png)   |

## Setup

| Before                                          | After                                         |
| ----------------------------------------------- | --------------------------------------------- |
| ![Setup, light, before](setup-light-before.png) | ![Setup, light, after](setup-light-after.png) |
| ![Setup, dark, before](setup-dark-before.png)   | ![Setup, dark, after](setup-dark-after.png)   |
