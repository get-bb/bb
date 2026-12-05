# Spike: bb box in the look of BB (Opus)

**Question.** Can all of bb box (the shell, Agents, Machines, the apps page, Settings, sign-in and
setup) look like BB's own web app while it keeps drawing with Astryx (`@astryxdesign/core`), restyled
through an Astryx theme, its tokens and components, and not BB's components? And if so, what goes
in the theme, what in `@bb-box/ui`, and how would the real restyle split into pieces of work?

This is a design round: mockups to choose a direction by. Nothing in the platform or the apps is
changed. Do Code is called Agents here, as it is being renamed.

**Second round.** The owner chose this direction and asked for three things, all in the mockups
now: in Agents' sidebar, Archived pinned to the bottom with the sections scrolling above it; under
it, the workspace's row from the Astra set (`.side-foot` in `spikes/bb-look-astra`), as the way to
an app's own settings, with Agents' settings page mocked; and a home page for bb box, with a
search over the apps and what they hold (Ctrl K), the apps to open, and what changed lately.

**Answer.** Yes, and closely. BB is a gray, flat app: one canvas, ink, and grays mixed between
them, Inter at 13px, 6px controls and 8px cards. Each of those maps onto an Astryx token one for
one, so one theme (`src/bbTheme.ts`, `defineTheme` over the neutral theme) carries all of BB's
colors light and dark, its type, radii and shadows, and its code colors. Nine small component
overrides in the same theme close the rest of the gap on controls (BB's outline button, its quiet
tag, flat cards, field labels, text inputs, code blocks, the switch). What a theme cannot carry is layout: BB has no gap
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
live; the rail, the rows and the search lead between them.

### Home

New in the second round. BB has no page for a workspace: its nearest is its home, a new thread
(`/`), so that is beside it.

| Mockup                                    | BB                                          |
| ----------------------------------------- | ------------------------------------------- |
| ![Home, light](shots/mock-home-light.png) | ![BB, light](shots/bb-agents-new-light.png) |
| ![Home, dark](shots/mock-home-dark.png)   | ![BB, dark](shots/bb-agents-new-dark.png)   |

### Home: the search open

"mac" typed: an app, a thread in Agents, a computer in Machines and a note, each group named by
the app it came from. BB's: its palette, Ctrl K, with "fix" typed.

| Mockup                                                        | BB                                           |
| ------------------------------------------------------------- | -------------------------------------------- |
| ![Home, search open, light](shots/mock-home-search-light.png) | ![BB, light](shots/bb-home-search-light.png) |
| ![Home, search open, dark](shots/mock-home-search-dark.png)   | ![BB, dark](shots/bb-home-search-dark.png)   |

### Agents: a thread

BB's: a thread (`/projects/<id>/threads/<id>`).

| Mockup                                                         | BB                                             |
| -------------------------------------------------------------- | ---------------------------------------------- |
| ![Agents: a thread, light](shots/mock-agents-thread-light.png) | ![BB, light](shots/bb-agents-thread-light.png) |
| ![Agents: a thread, dark](shots/mock-agents-thread-dark.png)   | ![BB, dark](shots/bb-agents-thread-dark.png)   |

### Agents: the Archived shelf open

The same thread with the Archived shelf at the foot of the sidebar opened (closed in the shot
above). BB's sidebar has no such shelf; Do Code's Settled shelf is the model.

| Mockup                                                                | BB                                             |
| --------------------------------------------------------------------- | ---------------------------------------------- |
| ![Agents: Archived open, light](shots/mock-agents-archived-light.png) | ![BB, light](shots/bb-agents-thread-light.png) |
| ![Agents: Archived open, dark](shots/mock-agents-archived-dark.png)   | ![BB, dark](shots/bb-agents-thread-dark.png)   |

### Agents: its settings

New in the second round: what the workspace's row at the foot of Agents' sidebar opens. BB's:
Settings, Providers (`/settings/providers`).

| Mockup                                                               | BB                                               |
| -------------------------------------------------------------------- | ------------------------------------------------ |
| ![Agents: its settings, light](shots/mock-agents-settings-light.png) | ![BB, light](shots/bb-agents-settings-light.png) |
| ![Agents: its settings, dark](shots/mock-agents-settings-dark.png)   | ![BB, dark](shots/bb-agents-settings-dark.png)   |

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
  person at the foot. At its top is the workspace's mark, and the mark is Home (ringed while Home
  is open), where BB has its sidebar toggle and then a Home entry. That settles the first round's
  question about the top of the rail.
- **Home is where bb box opens, and where the mark leads.** No sidebar, as Machines: the
  workspace's name and a line on it, the search field, the apps as cards (each with a live line:
  "1 working, 6 threads today", "2 of 3 online"), and Recent, a few things that changed across the
  apps. Nothing else, so it stays a page to pass through. Manage apps leads to Settings, Apps.
- **Search is the workspace's, Ctrl K (Cmd K on a Mac) from anywhere**, or the field on Home. It
  is Astryx's `CommandPalette` over one source: the installed apps first, then what each app lets
  it find, a few of each, grouped by app ("Threads in Agents", "Computers in Machines", "Notes"),
  with the words typed marked as BB marks them. Empty, it shows the apps and the latest threads.
  The one change it needs from the theme is no ring on its field (`bb-look.css`), as BB's.
- **Agents' sidebar:** the threads by when they changed (Today, Yesterday, Earlier), which scroll;
  under them Archived, a shelf pinned to the foot as Do Code's Settled shelf is today: a quiet
  divider row of its name, its count and a chevron. Opened, it unfolds upward from the foot (the
  latest archived threads with their dates, then All archived threads), the threads above giving
  way, and past half the sidebar it scrolls on its own. Then the workspace's row.
- **A thread's status is BB's glyph at the end of its row**, not a word. Each state is
  drawn as BB draws it in production (table below), and the mock's thread list shows them all,
  as do Home's Recent and the search's thread rows.
- **The workspace's row** (the Astra set's `.side-foot`) sits at the foot of every sidebar: the
  workspace's mark and name, the app it is in, and a gear. It is the way to the settings of where
  you are: in Agents it opens Agents' settings (lit while they are open), in Settings it is lit.
- **An app's own settings live in the app.** Agents' settings take its sidebar, as BB's Settings
  take BB's (Back to threads, then its pages): the agents and their sign-ins, with the default
  marked; the defaults a new thread starts with (model, reasoning, edits, where it runs); how
  threads behave (collapse finished turns, release idle agents, archive quiet threads); the
  editor. Workspace-wide settings (members, apps, sign-in, tokens, MCP clients) stay in Settings
  on the rail, which no longer lists the apps.
- **No floating sheet.** Today an app's view is a rounded, shadowed sheet inside an 8px gap. BB's
  view sits on the canvas, edge to edge, told from the sidebar by a seam.
- **Settings is BB's Settings:** a sidebar of pages (Members, Apps, Sign-in, Tokens, MCP clients),
  a header, one column of sections. Today it is one long page.
- **Apps is BB's Installed plugins:** a grid of cards with a search and Upload an app, removed apps
  in a section of their own. It is the owner's apps page, in Settings.
- **Machines is BB's Machines page** with the sidebar closed: an app with nothing to list beside
  its page needs no sidebar.
- **Agents is BB's thread view:** the user's turn in a tinted bubble, the agent's prose full width,
  tool calls as quiet lines ("Ran", "Read", "Edited +64 -3"), BB's composer. bb box's own: who
  wrote each turn (threads are shared), the computer and the project under the composer, and
  Shared in the header.
- **Sign-in is BB's pairing card, setup is BB's first-run page.**

### Thread status glyphs, from BB

`src/status.tsx` draws BB's own glyphs. Each piece comes from BB's code:

- **Which glyph a state gets:** BB's `ThreadStatusGlyph`
  (`apps/app/src/components/thread/ThreadStatusGlyph.tsx`).
- **Where it sits:** BB's `ThreadTrailingIndicator` slot in `ThreadRow`
  (`plugins/thread-list/app/rows/ThreadRow.tsx`). That is a 28px box flush with the row's end,
  the 16px glyph centred in it.
- **Sizes and tones:** `packages/shared-ui/src/components/ui/sidebar-row-classes.ts`.
- **The states, their labels and their order:** `packages/plugin-sdk/src/internal/thread-status.ts`.
  When a thread is in more than one state, the earlier one in the table wins.
- **The icons:** the Hugeicons that BB's `Icon` (`packages/shared-ui/src/components/ui/icon.tsx`)
  maps each name to, at its 1.5 stroke.
- **The shine:** BB's own `shine-sweep.png` mask, copied in.

"Muted" below is BB's `--muted-foreground`.

| State (BB's indicator)                         | Glyph (BB icon name, Hugeicon)     | Colour          | Motion           | In the mock                                                          |
| ---------------------------------------------- | ---------------------------------- | --------------- | ---------------- | -------------------------------------------------------------------- |
| Unread, failed (`unread-error`)                | `CircleX`, CancelCircleIcon        | `--destructive` | none             | Speed up the search index                                            |
| Needs input, a question (`waiting-for-input`)  | `CircleQuestion`, HelpCircleIcon   | muted at 75%    | none             | Fix the flaky checkout test                                          |
| Working with an unsent draft (`working-draft`) | `Edit`, Edit02Icon                 | muted at 50%    | shine            | Draft the apps API docs                                              |
| Plan mode (`plan-mode`)                        | `ListTodo`, CheckListIcon          | muted at 50%    | shine            | Release notes for 0.9                                                |
| Working (`runtime`)                            | `Loading`, Loading03Icon           | muted at 50%    | spins, 1s a turn | Restyle the shell like BB, Invite links that expire                  |
| Workflow running (`workflow`)                  | `Workflow`, WorkflowCircle03Icon   | muted at 50%    | shine            | Pair the Raspberry Pi                                                |
| Queued message failed (`queued-failed`)        | `CircleX`, CancelCircleIcon        | `--destructive` | none             | Move the store to SQLite                                             |
| Unread, finished (`unread-success`)            | a 5px dot                          | muted at 60%    | none             | Machines: show the last time seen; A setting to leave out the server |
| Background agent (`background-agent`)          | `UserRoundPlus`, UserAdd01Icon     | muted at 50%    | shine            | MCP clients sign in with OAuth                                       |
| Background command (`background-command`)      | `Terminal`, ComputerTerminal01Icon | muted at 50%    | shine            | Bump Astryx to 0.7.17                                                |
| Message waiting to send (`queued-waiting`)     | `Clock`, Clock01Icon               | muted at 75%    | none             | Why is the build slow on CI                                          |
| Unsent draft (`draft`)                         | `Edit`, Edit02Icon                 | muted           | none             | Explain the upload limits                                            |

Not in the mock:

- **Plugin row statuses** (`PluginThreadRowStatusIndicator`): a plugin's own icon, pulsing in
  green while it runs. No bb box app has one yet.
- **The split-pane mini map:** it replaces the glyph while a thread is open in a split, and bb
  box has no splits.
- **The archived glyph** (`Archive`): BB draws it outside the sidebar.

When reduced motion is on, the spin and the shine stop, as in BB.

Close-ups of the sidebar:
[light](shots/detail-agents-status-light.png), [dark](shots/detail-agents-status-dark.png).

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
- new: `Sidebar` with `SidebarRow` and `SidebarLabel` (28px rows, the open one filled; rows that
  scroll, a pinned part under them, a foot), `Shelf` (a divider row that unfolds upward), `WorkspaceFoot` (the workspace's row), `ViewHeader`,
  `Note` (BB's tinted note), `MetaLine` (a status dot and facts), `CardGrid` and `AppCard`.
  Astryx's `SideNav` was not used: its rows, sections and collapse are a different design from
  BB's flat list, and theming it into BB's would fight it;
- not used either: Astryx's `Chat*` components. BB's thread has no avatar column, the agent's
  prose runs full width and only the user's turn is a bubble; Agents keeps its own thread view
  (below).

The rail stays the shell's own (`platform/shell/src/Rail.tsx`), restyled. Home and the search are
the shell's too; the search is Astryx's `CommandPalette` and `Kbd` as they are.

### What changes per app

- **The shell** (`platform/shell`): the rail, its mark leading Home; no sheet round an app's
  frame; Settings split into pages with a sidebar, at `/settings/<page>`, the workspace's pages
  only; sign-in, join, approve and setup on the new card page and first-run page. New: Home at
  `/` and the search, with Ctrl K caught by the shell and by each app's frame (a frame has the
  keys when it has focus, so it passes them up: one message in the protocol). The theme reaches
  every frame through `UiProvider`, as now.
- **The platform**: for the search, a way for an app to answer it. The smallest: the app's
  manifest names a search route of its API, which the shell calls with the words and the person's
  session and which returns rows (a label, a line, a link into the app); an app without one is
  found by its name only. The same rows, newest first, fill Home's Recent. The apps list on Home
  is the installed apps the platform already knows, with a status line each app may answer.
- **Agents** (`agents/apps/web`, Tailwind beside Astryx): its token bridge
  (`apps/web/src/index.css`) already speaks BB's names (`--canvas`, `--ink`, `--sidebar`,
  `--border-seam`) and derives them from Astryx's tokens, so with the bb theme most of its colors
  follow by themselves. Then its own choices that differ from BB's: the view as a raised panel in
  front of the chrome (flatten it), the open row as a white chip (BB's `--sidebar-accent` fill), a
  message bubble's surface, the composer's raised hairline and shadow, the header, the 712px
  column, the "What should we work on?" heading on a new thread (BB has none). Its sidebar takes
  Archived as a shelf pinned to the foot (its Settled shelf's look and motion, moved out of the
  list's flow) and the workspace's row at its foot; its settings become a page of its
  own behind that row, on the new `@bb-box/ui` pieces; it answers the search with its threads. Its appearance and contrast tests
  (`appearanceContrast.test.ts`) will need their expectations moved to the new values.
- **Machines** (`apps/machines`): built from `@bb-box/ui`'s pieces already, so it mostly follows;
  then its rows take `MetaLine` and `Note`, and Add a computer moves to the section's head. It
  answers the search with its computers. With no sidebar it has no workspace row; settings of its
  own, if it gets any, would sit behind a gear in its header.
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
5. **Agents**, the largest: its bridge and flat view first, then the sidebar (with Archived and
   the workspace's row), the thread view, the composer, its settings page, each a piece that can
   land alone.
6. **Home and search.** The platform's search route for apps and the protocol message for Ctrl K
   from a frame; the shell's Home and palette; then Agents and Machines answering it.

### For the owner to decide

From the first round, still open, with what the second round did to each:

- What sits at the top of the rail. Home settles it here: the workspace's mark, and it leads Home.
  BB's sidebar toggle would still need a message from the shell to an app's frame.
- Settings as pages with a sidebar, as BB (these mockups), or one long page, as now. Unchanged;
  with each app's settings moved into the app, Settings holds the workspace's pages only, five,
  so one long page would be shorter than today's.
- Whether an app with nothing to list (Machines) draws a sidebar anyway, so every app reads the
  same, or none (these mockups, as BB with its sidebar closed). Unchanged, but it weighs more now:
  without a sidebar an app has no workspace row, so the way to its settings differs (a gear in its
  header).

New:

- What an app gives the search: by name only, or rows of its own through a search route (these
  mockups, for Agents, Machines and Notes); and whether Home's Recent comes from the same rows.
- Whether bb box opens on Home (these mockups) or on the app last open.
