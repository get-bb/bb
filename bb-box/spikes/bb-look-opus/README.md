# Spike: bb box in the look of BB (Opus)

**Question.** Can all of bb box (the shell, Agents, Machines, the apps page, Settings, sign-in and
setup) look like BB's own web app while it keeps drawing with Astryx (`@astryxdesign/core`), restyled
through an Astryx theme, its tokens and components, and not BB's components? And if so, what goes
in the theme, what in `@bb-box/ui`, and how would the real restyle split into pieces of work?

This is a design round: mockups to choose a direction by. Nothing in the platform or the apps is
changed. Do Code is called Agents here, as it is being renamed.

**Answer.** Yes, and closely. BB is a gray, flat app: one canvas, ink, and grays mixed between
them, Inter at 13px, 6px controls and 8px cards. Each of those maps onto an Astryx token one for
one, so one theme (`src/bbTheme.ts`, `defineTheme` over the neutral theme) carries all of BB's
colors light and dark, its type, radii and shadows, and its code colors. Eight small component
overrides in the same theme close the rest of the gap on controls (BB's outline button, its quiet
tag, flat cards, field labels, code blocks). What a theme cannot carry is layout: BB has no gap
and no floating sheet, a 48px rail, a flat sidebar a step of gray into the canvas, a 48px header
with a faint seam, one 728px column of bordered cards. Those are about 400 lines of CSS over plain
markup and Astryx components (`src/bb-look.css`, `src/shell.tsx`), which in the real restyle are
`@bb-box/ui`'s pieces and the shell's rail. Every screen below is drawn that way; set beside BB's
own at the same size, the differences left are content, not look.

## Run it

From `bb-box/` (Node 24, pnpm 11):

```
pnpm install
cd spikes/bb-look-opus
pnpm dev        # http://127.0.0.1:20870/ lists the screens; ?mode=dark for dark
pnpm shots      # writes shots/mock-*.png, light and dark, at 1440 by 900
```

`pnpm shots` drives Chromium with playwright-core: `pnpm exec playwright-core install chromium`
once, if it is not there.

### The reference screenshots

`shots/bb-*.png` are BB's own web app (`apps/app` at the repository's root; `apps/web` is the
marketing site) as its demo server serves it, with its sample threads: `node reference.ts <url>`.
The demo carries only the Navigation and Thread list plugins, so for these shots the Composer
plugin was added to it by hand (in the root: `pnpm --filter bb-plugin-bb--composer prepare:bundled`,
then `"composer"` added to the list in `apps/demo-server/scripts/build-assets.ts`, not committed),
then `pnpm exec turbo run build --filter=@bb/demo-server` and
`pnpm --filter @bb/demo-server exec wrangler dev --local --port 41998`. `reference.ts` marks BB's
first-run guide done, or starts signed out for the sign-in card, by rewriting what the demo
serves. `shots/now-*.png` are bb box as it is today, for comparison.

## The screens

Each mockup beside the BB page it follows, light then dark. Pick a screen in `pnpm dev` to see it
live.

### Agents: a thread

BB's: a thread (`/projects/<id>/threads/<id>`).

| Mockup                                                         | BB                                             |
| -------------------------------------------------------------- | ---------------------------------------------- |
| ![Agents: a thread, light](shots/mock-agents-thread-light.png) | ![BB, light](shots/bb-agents-thread-light.png) |
| ![Agents: a thread, dark](shots/mock-agents-thread-dark.png)   | ![BB, dark](shots/bb-agents-thread-dark.png)   |

### Agents: a new thread

BB's: home, a new thread (`/`).

| Mockup                                                          | BB                                          |
| --------------------------------------------------------------- | ------------------------------------------- |
| ![Agents: a new thread, light](shots/mock-agents-new-light.png) | ![BB, light](shots/bb-agents-new-light.png) |
| ![Agents: a new thread, dark](shots/mock-agents-new-dark.png)   | ![BB, dark](shots/bb-agents-new-dark.png)   |

### Machines

BB's: Settings, Machines (`/settings/machines`).

| Mockup                                            | BB                                        |
| ------------------------------------------------- | ----------------------------------------- |
| ![Machines, light](shots/mock-machines-light.png) | ![BB, light](shots/bb-machines-light.png) |
| ![Machines, dark](shots/mock-machines-dark.png)   | ![BB, dark](shots/bb-machines-dark.png)   |

### Settings: members

BB's: Settings, General (`/settings`).

| Mockup                                                             | BB                                                |
| ------------------------------------------------------------------ | ------------------------------------------------- |
| ![Settings: members, light](shots/mock-settings-members-light.png) | ![BB, light](shots/bb-settings-members-light.png) |
| ![Settings: members, dark](shots/mock-settings-members-dark.png)   | ![BB, dark](shots/bb-settings-members-dark.png)   |

### Settings: apps

BB's: Settings, Installed plugins (`/settings/plugins`).

| Mockup                                                       | BB                                             |
| ------------------------------------------------------------ | ---------------------------------------------- |
| ![Settings: apps, light](shots/mock-settings-apps-light.png) | ![BB, light](shots/bb-settings-apps-light.png) |
| ![Settings: apps, dark](shots/mock-settings-apps-dark.png)   | ![BB, dark](shots/bb-settings-apps-dark.png)   |

### Sign in

BB's: the pairing card a signed-out browser gets.

| Mockup                                          | BB                                       |
| ----------------------------------------------- | ---------------------------------------- |
| ![Sign in, light](shots/mock-sign-in-light.png) | ![BB, light](shots/bb-sign-in-light.png) |
| ![Sign in, dark](shots/mock-sign-in-dark.png)   | ![BB, dark](shots/bb-sign-in-dark.png)   |

### Setup

BB's: the first-run guide.

| Mockup                                      | BB                                     |
| ------------------------------------------- | -------------------------------------- |
| ![Setup, light](shots/mock-setup-light.png) | ![BB, light](shots/bb-setup-light.png) |
| ![Setup, dark](shots/mock-setup-dark.png)   | ![BB, dark](shots/bb-setup-dark.png)   |

### bb box today

| Agents                                    | Machines                                      | Settings                                      | Setup                                   |
| ----------------------------------------- | --------------------------------------------- | --------------------------------------------- | --------------------------------------- |
| ![Agents now](shots/now-agents-light.png) | ![Machines now](shots/now-machines-light.png) | ![Settings now](shots/now-settings-light.png) | ![Setup now](shots/now-setup-light.png) |

## What the mockups chose

- **The shell's rail is BB's rail.** 48px, a step darker than the sidebar, 24px entries with the
  open one filled. BB's rail holds its own pages; bb box's holds its apps, then Settings and the
  person at the foot. At its top is the workspace's mark where BB has its sidebar toggle: an
  app's sidebar is inside the app's frame, and the shell cannot fold it without a protocol
  message it does not have.
- **No floating sheet.** Today an app's view is a rounded, shadowed sheet inside an 8px gap. BB's
  view sits on the canvas, edge to edge, told from the sidebar by a seam.
- **Settings is BB's Settings:** a sidebar of pages (Members, Apps, Sign-in, Tokens, MCP clients,
  then each app's), a header, one column of sections. Today it is one long page.
- **Apps is BB's Installed plugins:** a grid of cards with a search and Upload an app, removed apps
  in a section of their own. It is the owner's apps page, in Settings.
- **Machines is BB's Machines page** with the sidebar closed: an app with nothing to list beside
  its page needs no sidebar.
- **Agents is BB's thread view:** the user's turn in a tinted bubble, the agent's prose full width,
  tool calls as quiet lines ("Ran", "Read", "Edited +64 -3"), BB's composer. bb box's own: who
  wrote each turn (threads are shared), the computer and the project under the composer, and
  Shared in the header.
- **Sign-in is BB's pairing card, setup is BB's first-run page.**

## The plan

### Tokens: BB to Astryx

BB's values are in `apps/app/src/components/ui/theme.css` (root of the repository). BB mixes ink
into the canvas for its grays; `bbTheme.ts` writes the mixes out as the oklch they resolve to.

| BB                                                             | Light                                        | Dark                | Astryx                                                                                                                          |
| -------------------------------------------------------------- | -------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--canvas` (and `--background`, `--card`, `--popover`)         | `oklch(1 0 0)`                               | `oklch(0.195 0 0)`  | `--color-background-body`, `-surface`, `-card`, `-popover`                                                                      |
| `--ink` (`--foreground`)                                       | `oklch(0.3211 0 0)`                          | `oklch(0.81 0 0)`   | `--color-text-primary`, `--color-icon-primary`                                                                                  |
| `--primary`, `--primary-foreground`                            | `0.27`, white                                | `0.82`, `0.2178`    | `--color-accent`, `--color-on-accent` (and `text-accent`, `icon-accent`)                                                        |
| `--subtle-foreground`                                          | `oklch(0.5 0 0)`                             | `oklch(0.68 0 0)`   | `--color-text-secondary`                                                                                                        |
| `--muted-foreground`                                           | `oklch(0.44 0 0)`                            | `oklch(0.78 0 0)`   | `--color-icon-secondary`                                                                                                        |
| `--state-hover`, `--state-active`                              | ink at 5.9%, 11.8%                           | ink at 13.8%, 22.5% | `--color-overlay-hover`, `--color-overlay-pressed`                                                                              |
| `--secondary`                                                  | ink 8%                                       | ink 13%             | `--color-neutral` (as an alpha)                                                                                                 |
| `--surface-recessed-soft-solid`                                | ink 4.2%                                     | ink 4.2%            | `--color-background-muted`                                                                                                      |
| `--border`                                                     | ink 14%                                      | ink 19.4%           | `--color-border`                                                                                                                |
| `--input`                                                      | ink 29.5%                                    | ink 32.6%           | `--color-border-emphasized`                                                                                                     |
| `--success`, `--warning`, `--destructive`, `--timeline-accent` | BB's                                         | BB's                | `--color-success`, `-warning`, `-error`, `-info`, with their `text-` and `-muted`                                               |
| `--sidebar`, `--sidebar-accent`, `--border-seam`, the rail     | ink 2.2%, 8%, 9.5%, rail 6% over the sidebar | 4.3%, 12%, 11%      | the theme's local tokens `--bb-sidebar`, `--bb-sidebar-accent`, `--bb-border-seam`, `--bb-rail` (Astryx has no role for chrome) |
| sugar-high's `--sh-*` code colors                              | BB's                                         | BB's                | the theme's `syntax` (`defineSyntaxTheme`)                                                                                      |

|                 | BB                                                                                      | Astryx                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Face            | Inter Variable                                                                          | `typography.body.family`, as bb box has it already                                                                                |
| Text            | 13px (`text-sm`), line 1.43; 21px lines in a message                                    | `--font-size-base` `0.8125rem`, `--text-body-leading`                                                                             |
| Small           | 12px (`text-xs`), line 16px                                                             | `--font-size-sm`, `--text-supporting-*`                                                                                           |
| Titles          | 13px semibold in Settings and headers; 15px in a message; 24px for a page's one heading | `--text-heading-3`, `-2`, `-1`                                                                                                    |
| Code            | ui-monospace 12px                                                                       | `typography.code`, `--text-code-size`                                                                                             |
| Spacing         | Tailwind's 4px step                                                                     | Astryx's `--spacing-*` is the same step: no change                                                                                |
| Control heights | 28, 32, 36px (`h-7`, `h-8`, `h-9`)                                                      | `--size-element-sm`, `-md`, `-lg` are the same: no change                                                                         |
| Radii           | 4px, 6px (controls, rows), 8px (cards), 12px (bubble, composer, plugin cards)           | `--radius-inner` 4, `--radius-element` 6, `--radius-container` 8, `--radius-page` and `--radius-chat` 12 (neutral: 6, 10, 12, 28) |
| Shadows         | a flat 2px drop (`--shadow-xs`, `-md`, `-xl`); cards have none                          | `--shadow-low`, `-med`, `-high`; cards flat by an override                                                                        |

### In the theme, or a wrapper in @bb-box/ui

**The theme** (`bbTheme.ts`; for real, built once with `astryx theme build` into a CSS file, as the
neutral theme ships, and set by `UiProvider` in place of neutral and of the adjustments block in
`packages/ui/src/styles.css`):

- every token in the tables above, light and dark, and the code colors;
- `button`: weight 500, the small one at 12px, `secondary` as BB's outline (the canvas inside a
  line of `--color-border-emphasized`), `ghost` only a hover tint;
- `badge`: BB's quiet tag (10px, a hairline, a faint fill), for "Owner", "server", "Uses every API";
- `card`: flat, a border and no shadow;
- `field-label`: medium, not semibold;
- `text-input`: 6px corners;
- `code-block`, `code-block-header`, `code-block-title`: one faintly tinted box, its language small
  and upper case at the top, as BB's;
- `switch`: the off track in BB's input gray.

Astryx components drawn as they are, under the theme: `Button`, `IconButton`, `MoreMenu`,
`TextInput`, `Switch`, `Badge`, `Avatar`, `Tooltip`, `CodeBlock`.

**Wrappers in `@bb-box/ui`** (markup and CSS over the theme's tokens, `shell.tsx` and
`bb-look.css` here), for layout Astryx has no part for, or where its part is built otherwise
than BB's:

- `Sheet` becomes flat (no gap, border, corners or shadow); `Page` gains the 48px header and the
  728px column; `Section`, `Group`, `Row` and `ListRow` keep their APIs and take BB's section
  heads and bordered cards;
- new: `Sidebar` with `SidebarRow` and `SidebarLabel` (28px rows, the open one filled), `ViewHeader`,
  `Note` (BB's tinted note), `MetaLine` (a status dot and facts), `CardGrid` and `AppCard`.
  Astryx's `SideNav` was not used: its rows, sections and collapse are a different design from
  BB's flat list, and theming it into BB's would fight it;
- not used either: Astryx's `Chat*` components. BB's thread has no avatar column, the agent's
  prose runs full width and only the user's turn is a bubble; Agents keeps its own thread view
  (below).

The rail stays the shell's own (`platform/shell/src/Rail.tsx`), restyled.

### What changes per app

- **The shell** (`platform/shell`): the rail; no sheet round an app's frame; Settings split into
  pages with a sidebar, at `/settings/<page>`; sign-in, join, approve and setup on the new card
  page and first-run page. The theme reaches every frame through `UiProvider`, as now.
- **Agents** (`do-code/apps/web`, Tailwind beside Astryx): its token bridge
  (`apps/web/src/index.css`) already speaks BB's names (`--canvas`, `--ink`, `--sidebar`,
  `--border-seam`) and derives them from Astryx's tokens, so with the bb theme most of its colors
  follow by themselves. Then its own choices that differ from BB's: the view as a raised panel in
  front of the chrome (flatten it), the open row as a white chip (BB's `--sidebar-accent` fill), a
  message bubble's surface, the composer's raised hairline and shadow, the header, the 712px
  column, the "What should we work on?" heading on a new thread (BB has none). Its settings pages
  move to the new `@bb-box/ui` pieces. Its appearance and contrast tests
  (`appearanceContrast.test.ts`) will need their expectations moved to the new values.
- **Machines** (`apps/machines`): built from `@bb-box/ui`'s pieces already, so it mostly follows;
  then its rows take `MetaLine` and `Note`, and Add a computer moves to the section's head.
- **Hello**: nothing beyond `@bb-box/ui`.

### Pieces of work

Each ends with the page screenshots (`platform/test/apps-shots.ts`, `apps/machines/test/screenshots.ts`)
compared with BB's, light and dark, and `pnpm check`.

1. **The theme.** `bbTheme` in `@bb-box/ui` (or a package of its own), built to CSS; `UiProvider` and
   `styles.css` switch to it. Everything Astryx draws changes at once; layout does not.
2. **`@bb-box/ui`'s pieces.** Flat `Sheet`, `Page` with its header, BB's sections and cards, the new
   sidebar pieces, `Note`, `MetaLine`, `CardGrid`; `docs/app-page.md` updated.
3. **The shell.** The rail; Settings as pages with a sidebar (a routing change as well as a look);
   the pages before the workspace.
4. **Machines** onto the new pieces.
5. **Agents**, the largest: its bridge and flat view first, then the sidebar, the thread view, the
   composer, its settings pages, each a piece that can land alone.

### For the owner to decide

- What sits at the top of the rail: the workspace's mark (these mockups), or BB's sidebar toggle,
  which needs a message from the shell to an app's frame that the protocol does not have.
- Settings as pages with a sidebar, as BB (these mockups), or one long page, as now.
- Whether an app with nothing to list (Machines) draws a sidebar anyway, so every app reads the
  same, or none (these mockups, as BB with its sidebar closed).
