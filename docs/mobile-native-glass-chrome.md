# Native Liquid Glass chrome on iPhone (phase 1)

The iPhone app is a WebView around the web app. On iOS 26+ the shell can draw
real Liquid Glass controls over the page for chrome that does not scroll on
the thread screen: the floating buttons, the thread menu, and confirmation
action sheets. The page keeps owning layout, state and behavior; the shell
only draws and reports taps. Browsers, desktop and older shells keep the web
controls, and other routes stay web-only in phase 1.

## Capability

The shell adds `glass-chrome` to the handshake `capabilities` only when
`expo-glass-effect` reports both `isLiquidGlassAvailable()` and
`isGlassEffectAPIAvailable()`. `MOBILE_BRIDGE_VERSION` is 7. A page uses native
chrome when the capability is present and the viewport is compact
(`useNativeGlassChrome()`). Without it, nothing changes on the page.

## Bridge messages

Schemas live in `packages/mobile-bridge/src/chrome.ts`.

| Direction    | Message                                                 | Purpose                                                                                         |
| ------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| page → shell | `{type: "chrome", snapshot}`                            | `{revision, colorScheme, items[]}`; item `{id, label, symbol, frame, hidden, disabled?, menu?}` |
| shell → page | `{type: "chrome-activate", revision, itemId, entryId?}` | A button tap (no `entryId`) or a menu pick                                                      |
| page → shell | `{type: "action-sheet", sheet}`                         | `{id, title?, message?, entries[]}`, fire-and-forget                                            |
| shell → page | `{type: "action-sheet-result", id, entryId \| null}`    | The pick, or `null` on cancel                                                                   |

- **App document only.** The shell never loads server content under `/api/`
  (file previews, raw files, plugin HTTP routes) as the top-level document:
  `resolveTopLevelNavigation` saves it as a download instead, and other sites
  open externally. The receiver then accepts `chrome` and `action-sheet` only
  when the sender is the main frame (`WKFrameInfo.isMainFrame`, added as
  `isTopFrame` by the repo's react-native-webview patch) and the main frame's
  URL is an app route (`isAppDocumentUrl`: the profile's server origin and
  prefix, outside `/api/`). The navigation policy is the boundary; the URL
  check is a second line. A script in a file-preview iframe or a raw file
  cannot draw or open native UI.
- **Snapshots** are whole, carry an increasing `revision`, and are
  deduplicated by what they draw plus each slot's target. The shell drops
  older revisions. An empty `items` list clears the overlay; the shell also
  clears it on page load and content-process termination.
- **Identity.** Menu entry ids are the action key, and a choice's id is the
  action key plus the choice id, percent-encoded. The page keeps each slot's
  target (`thread:<id>`) and the published rows for the last 8 revisions. A
  pick runs only when the revision is still kept, the slot's current target
  matches the one the user saw, and the picked row's operation is unchanged:
  same label, destructive and selected state (for a choice, the same parent
  and choice label). A button tap also needs the same label and symbol. So a
  pick on Pin after the row became Unpin, or one for another thread or a
  removed choice, is discarded, never re-pointed.
- **Limits.** Ids match `^[A-Za-z0-9_.:/%-]+$`, symbols `^[a-z0-9.]+$`. A
  snapshot holds at most 16 items, each menu at most 128 rows and the
  snapshot 256 rows (sections ≤ 16, rows per section ≤ 64, choices ≤ 64).
  The page validates every snapshot with the same schema before posting,
  publishes at most the 16 lowest-`order` slots, and puts at most 4 plugin
  header buttons on glass. A menu that does not fit is dropped from the
  snapshot, largest first; its glass button then forwards the tap to the web
  menu, so the toolbar is never dropped or frozen.
- **One line per row.** iOS wraps menu text it cannot fit. Measured on an
  iPhone 18 Pro simulator (iOS 27.2, 402 pt, default text size) with
  mixed-case text: the tightest row is a submenu parent (icon plus chevron),
  which holds 18 characters ("Send the weekly st"; 19 wrapped) and a
  22-character subtitle (24 wrapped). Leaf rows with an icon hold 19, checked
  choices 19, and plain choices 22. A menu with any row or choice label over
  18 units, or any subtitle or choice heading over 22, stays on the web. CJK
  and emoji count as 2 units. Hints are footnote paragraphs and may wrap.
  Larger Dynamic Type sizes and runs of wide capitals can still wrap under the
  cap. Stock rows are at most 16 characters; "Notifications unavailable" (25)
  sends the menu to the web in that error state, and so does one user-named
  section over 18 characters in Move to section.
- **Rows** carry `label`, optional `accessibilityLabel`, `symbol`, `detail`
  (a subtitle), `destructive`, `disabled`; a submenu adds `heading` (a section
  title) and `hint` (a footnote row) and its choices carry `selected`.
- **Action sheets** are a post plus result event rather than a `request`, so
  there is no 10 s request timeout while the user decides. A new sheet that
  replaces an open one answers the old one with `null`, and a late dismissal
  only clears the sheet whose id is visible.

## Layout sync

- The page registers a slot per control (`useNativeChromeSlot(id, spec)`) and
  keeps the real web control in place as an `opacity-0` placeholder, so the
  web layout is identical in both modes.
- `measureChromeSlot` reads `getBoundingClientRect()` and subtracts the
  `visualViewport` offset, so frames are in the WebView's visible coordinate
  space. The WebView is full screen and the page already pads for the safe
  area, so the native side adds no offsets.
- One `requestAnimationFrame` republish follows: placeholder size changes
  (`observeSharedResize`), body child-list changes (portals mounting or
  leaving), any child-list change inside the plugin overlay host (the host
  registers itself with `observeNativeChromeLayerHost`),
  `data-state`/`inert`/`hidden` changes, `<html>` class/style changes, window
  and `visualViewport` resize/scroll (keyboard), visibility changes, and the
  shell's `resume` and `safe-area` events. The body observations use separate
  observers, so neither replaces the other.
- Motion is polled, not tracked. A `transitionrun` or `animationstart` on an
  ancestor of a control, or on a cover layer itself (a direct child of
  `<body>` other than `#root`, or an out-of-flow `[data-state]` element such
  as a drawer), schedules a publish. After every publish the store checks
  `document.getAnimations()`: while any running animation with a finite end
  targets such an element, it re-measures on the next frame, and it stops when
  none remain. The store keeps no per-element motion state, so removed
  portals are never retained. Endless animations (spinners) and animations
  inside the timeline are ignored. Menus are built once per spec and reused
  across frames.
- The native side centers a 36–44 pt circle on each frame.

## Hit-testing

- The overlay is a `box-none` container: only the glass controls take
  touches; everything else falls through to the WebView.
- A slot is `hidden` when its placeholder is detached, off screen, under an
  `inert` ancestor, or covered: `document.elementFromPoint` at the frame's
  center must return the placeholder or a descendant. That hides the glass
  when a drawer, dialog, popover or static portal covers its spot.
- A button tap calls `element.click()` on the placeholder, so the web handlers
  run unchanged. The "…" placeholder is the real web menu trigger.

## Plugin path

Plugins use the existing `app.slots.experimental_threadAction`. A
`placement: "header"` action becomes a glass toolbar button; a menu action
becomes a native menu row; `choices` become a native submenu with a checkmark
on the selected choice. `PluginThreadAction.experimental_sfSymbol` picks the
SF Symbol (otherwise the icon maps through `SF_SYMBOL_BY_ICON`, then
`circle`). `PluginThreadAction.experimental_shortLabel` replaces a label that
would wrap in the native menu, where `label` stays the accessible name. The
first four header actions become glass buttons; the rest move into the thread
menu, as they do in the compact web header. The page publishes at most 16
slots, lowest `order` first.

Both renderers read one model, `useThreadActionMenuModel`: the web menu
renders its sections, and `toNativeChromeMenu` projects the same sections to
native rows. One contract fixture, `CHROME_MENU_CONTRACT` in
`@bb/mobile-bridge/testing`, holds the wire rows and the rows a user should
see. The app test checks that the real projection produces that wire and that
the web menu shows those rows. The mobile test renders the same wire through
`NativeChromeOverlay` with a mocked `@expo/ui` and checks the SwiftUI rows:
names, disabled and destructive state, choice heading, selection and hint.
Core's thread actions are registrations on the same slot (Copy link sets an
SF Symbol, "New thread in environment" sets the short label "New thread
here"), and Notifications sets a symbol per effective level. The sidebar
toggle, right-panel toggle and "…" button are not thread actions; they
register through the same internal slot store that renders plugin header
buttons.

## Press feedback

Glass buttons use `glassEffect` with `interactive: false` and an `Image`
with `onTapGesture` instead of a SwiftUI `Button`, so pressing one neither
lights the glass nor dims the glyph. The "…" button is a system `Menu`, which
opens on touch-down. Menu rows are drawn by iOS, which wraps long labels;
`experimental_shortLabel` keeps a row on one line.

## Accessibility

- VoiceOver, Voice Control and Switch Control use the web placeholders: they
  stay in the accessibility tree with their labels at the glass frames, and
  the glass layer is hidden from assistive technology. Order is DOM order:
  the sidebar toggle renders before the content inset, so VoiceOver reads the
  sidebar toggle, the header, Thread actions, plugin buttons and the
  right-panel toggle, then the timeline and composer.
- Activating a placeholder runs the web control, so a VoiceOver user gets the
  web thread menu, which shows the same model as the native one.
- Native menu rows set `accessibilityLabel` to the full label plus `detail`
  when the row shows a short label or a subtitle.
- Tested: VoiceOver reading order on iOS 27.2. Not yet tested: VoiceOver
  double-tap activation, Voice Control and Switch Control.

## Action sheets

Phase 1 presents the native delete sheet only on the thread route. Deleting
from Home or any other route uses the web confirm dialog.

## Fallback

- Shell without `glass-chrome` (older app, Android, iOS < 26): the page
  renders the web buttons, web menu and web confirm dialog.
- Browser and desktop: no native shell, same web components.
- A menu over the limits stays on the web behind a glass button.
- A shell bundle without the overlay renders nothing; the platform-default
  `NativeChromeOverlay.tsx` reports the feature unsupported.

## Phase 2 outline

- Composer bar and its send/attach buttons as native glass, with keyboard
  tracking driven by the native keyboard frame instead of `visualViewport`.
- Native sheets filled from plugin data (SwiftUI `Form`/`List`) for pickers
  such as model, project and environment.
- Glass chrome on other routes, a bottom toolbar, and context menus on
  timeline rows.
