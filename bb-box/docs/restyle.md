# The restyle: bb box in the look of BB

bb box is being restyled to look like BB's own web app (`apps/app` at the repository's root),
while it keeps drawing with Astryx (`@astryxdesign/core`). This page is the brief for that work:
the owner's goal, the design the owner approved, what the owner decided, and the phases it is
built in. Written 2026-12-05.

## The goal

One product. A person who uses BB and bb box should see the same app: BB's gray, flat chrome
(one canvas, ink, and the grays mixed between them), Inter at 13px, 6px controls and 8px cards,
a 48px rail, a flat sidebar, a 48px header with a faint seam, one column of bordered cards, and
BB's own thread status glyphs. Astryx stays the component library: the look comes from an
Astryx theme and a few layout pieces in `@bb-box/ui`, not from BB's components.

## The approved design

The spike in draft PR [#8790](https://github.com/get-bb/bb/pull/8790), branch
`bb-box-bb-look-opus`, folder
[`bb-box/spikes/bb-look-opus/`](https://github.com/get-bb/bb/tree/bb-box-bb-look-opus/bb-box/spikes/bb-look-opus).
Its README has the plan: the token table (BB's values to Astryx's tokens), the component
overrides, the layout pieces, and what changes in each app. Its `shots/mock-*.png` beside
`shots/bb-*.png` are the target, light and dark: a screen is done when it reads as its mockup
does. BB's own values are in `apps/app/src/components/ui/theme.css` and its components in
`apps/app`. The spike stays a spike; what the real code needs from it is copied in (phase 1).

## Decided

By the owner, on the spike:

- **The Opus direction** (that spike, over the others).
- **Agents' sidebar: Archived pinned to the bottom.** The threads by when they changed scroll;
  under them Archived, a shelf pinned to the foot (its name, its count and a chevron), which
  unfolds upward when opened.
- **A workspace row at the foot of an app's sidebar** (the workspace's mark and name, the app
  it is in, a gear). It leads to that app's own settings; the workspace's settings stay in
  Settings on the rail.
- **BB's production thread status icons**, at the end of a thread's row, each state drawn as
  BB draws it (the spike's status table), its motion stopped under reduced motion.
- **A home page that navigates and searches apps**: the apps to open, a search over the apps
  and what they hold (Ctrl K, Cmd K on a Mac, from anywhere), what changed lately.
- **Settings as separate pages with a sidebar** (Members, Apps, Sign-in, Tokens, MCP clients),
  as BB's Settings, in place of one long page.
- **No sidebar for an app with nothing to list beside its page**, such as Machines.
- **The rail's top mark leads Home.**

Home opens at `/`. Each app may list items through a declared public query, called as
the signed-in person from the shell. Search and Recent use the same rows
([protocol page 1](protocol/1-manifest.md#home-itemquery)).

## What holds

- Astryx is the component library. The look is `@bb-box/ui`'s: bb box's theme
  (`defineTheme` over Astryx's neutral theme, built to CSS) and the layout pieces a theme
  cannot carry. An app's page takes both through `UiProvider` (docs/app-page.md); Agents' page
  takes the theme as it is (`@bb-box/ui/theme`, `@bb-box/ui/theme.css`).
- One origin: fonts and every other file come from bb box's own origin, never a CDN
  (protocol page 4).
- `@bb-box/ui` is plain TypeScript and React for an app's author: no Effect in it.
- Where code moves away from the spike, the mockups still decide how it looks.

## The phases

**Phase 1, the foundation** (this brief's first PR): the theme, light and dark, in
`@bb-box/ui` and used by the shell and every frame; the layout pieces in `@bb-box/ui` (the
flat sheet, the 48px header, the 728px column of cards, settings rows and list rows, the flat
sidebar with its sections, pinned shelf and workspace row, sidebar links, the rail's parts,
cards for apps, BB's thread status glyph); and everything switched to the theme, so the shell
and the apps take BB's colors, type and controls without looking broken. No app's layout is
reworked in it. Its gallery (`packages/ui/gallery`, `pnpm gallery` there) shows every piece
at once, and its browser test (`packages/ui/test/pieces.test.ts`) holds them to their sizes.

**Phase 2**, in parallel once phase 1 is merged, each mostly applying phase 1's pieces:

- **(a) The shell**: the rail as BB's (`Rail`, `RailMark` leading Home, `RailEntry`), no
  sheet round an app's frame; Home at `/` with the apps (`CardGrid`, `AppCard`) and the
  search (Astryx's `CommandPalette`, Ctrl K caught by the shell and passed up by each frame:
  one message in the protocol); Settings as pages with a sidebar at `/settings/<page>`, the
  workspace's pages only; sign-in, join, approve and setup on BB's card page and first-run page.
- **(b) Machines**: no sidebar; its rows with `MetaLine` and `MetaDot`, `Note` at the head,
  Add a computer at the section's head (`Section`'s `end`).
- **(c) Agents**: its token bridge (`agents/apps/web/src/index.css`) onto the theme, the view
  flat on the canvas, its sidebar (Archived as a `Shelf` in the sidebar's pinned part, the
  `WorkspaceFoot`, `ThreadStatusSlot` at the end of each row), the thread view and composer as
  BB's, and its own settings page behind the workspace row. Its screens beside the mockups,
  and where they still differ: [restyle/agents](restyle/agents/README.md).

Each ends with its screens (`platform/test/restyle-shots.ts`, and each app's own screenshot
script) beside the mockups, light and dark, and `pnpm check`.
