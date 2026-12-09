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
chrome when the capability is present, the viewport is compact and the
native chrome chunk has not failed to load (`useNativeGlassChrome()`, see
Loading). Without it, nothing changes on the page.

## Bridge messages

Page-to-shell schemas live in `packages/mobile-bridge/src/chrome.ts`; the
`chrome-activate` and `action-sheet-result` events and `chromeIdSchema` live
in `chrome-events.ts`.

| Direction    | Message                                                 | Purpose                                                                                         |
| ------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| page → shell | `{type: "chrome", snapshot}`                            | `{revision, colorScheme, items[]}`; item `{id, label, symbol, frame, hidden, disabled?, menu?}` |
| shell → page | `{type: "chrome-activate", revision, itemId, entryId?}` | A button tap (no `entryId`) or a menu pick                                                      |
| page → shell | `{type: "action-sheet", sheet}`                         | `{id, title?, message?, entries[]}`, fire-and-forget                                            |
| shell → page | `{type: "action-sheet-result", id, entryId \| null}`    | The pick, or `null` on cancel                                                                   |

- **Thread document only, default deny.** One classifier,
  `classifyShellDocument` in `@bb/client-core`, decides both what the
  top-level document may be and whether it may present native UI. It
  canonicalizes the path exactly as the server's router (Hono's `getPath`:
  slice the path from the href, then `decodeURI` with `%25` kept) and returns
  `thread`, `app`, `server`, `outside`, `external` or `refused`. Anything it
  cannot positively place is `refused`.
  - Navigation (`resolveTopLevelNavigation`): `thread` and `app` load,
    `server` (`/api/*`, `/install*`, `/assets/*`, `/health`, under or
    outside the profile's prefix, in any encoded, dot-segment or backslash
    form that routes there) is saved as a download, `outside` and `external`
    open externally when openable, and `refused` is ignored.
  - Presentation (`receivePageMessage`): `chrome` and `action-sheet` are
    accepted only from the main frame (`WKFrameInfo.isMainFrame`, added as
    `isTopFrame` by the repo's react-native-webview patch) whose URL
    classifies as `thread`: the profile's origin and prefix (canonicalized
    like the target, so `/Team%20BB/` and `/Team BB/` are one prefix), an exact
    `/threads/<id>` or `/projects/<id>/threads/<id>` path, and no `%` in the
    raw path after the prefix. Home, settings and every other app route are refused, as are
    file previews in any spelling. An empty chrome snapshot from the main
    frame is always accepted, so leaving a thread clears the glass.
  - The page gates itself with the same classifier: `useNativeGlassChrome`
    is true only when the router location, on the page's own origin,
    classifies as `thread`. So the page hides its web controls only where
    the shell will draw glass, and a prefixed profile (the page has no
    prefix) errs toward the web header. The native delete sheet follows the
    same gate.
  - A refused `chrome` clears the overlay and a refused `action-sheet` is
    answered with `null` (cancel), so the page never waits on it.
  - `SHELL_DOCUMENT_FIXTURES` (`@bb/client-core/shell-route-fixtures`)
    holds the equivalent-path forms. The client test checks the classifier
    against them, the mobile test checks navigation, and a server test
    mounts the server's route shapes on a real Hono app and checks each
    fixture reaches the route and canonical path the classifier predicts.
  - The navigation policy is the boundary; the presentation check is a
    second line. Same-document `pushState`/`replaceState` by a script
    already running in the app document is not a boundary and is untested.
- **Snapshots** are whole, carry an increasing `revision`, and are
  deduplicated by what they draw plus each slot's target. The shell drops
  older revisions. An empty `items` list clears the overlay; the shell also
  clears it on page load and content-process termination.
- **Identity.** Menu entry ids are the action key, and a choice's id is the
  action key plus the choice id, percent-encoded. The page keeps each slot's
  target (`thread:<id>`) and the published rows for the last 8 revisions. A
  pick runs only when the revision is still kept, the slot's current target
  matches the one the user saw, and the picked row's operation is unchanged:
  same id, label, subtitle, accessible name, symbol, destructive, selected
  and disabled state and submenu shape (for a choice, all of those parent
  fields plus the submenu heading, and the choice id, label, accessible name,
  symbol, destructive, selected and disabled state). Any difference discards the pick; a reorder
  that keeps those fields still runs. A button tap also needs the same label
  and symbol. So a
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
- **One line per row.** iOS wraps menu text it cannot fit, so the page
  measures every label before it offers a native menu. A label, subtitle or
  choice heading with an explicit line break (`\n`, `\r`, U+2028, U+2029)
  sends the menu to the web. Otherwise the page measures each string with
  canvas `measureText` in the system UI font at the menu's text size (row and
  choice labels at 17 px, subtitles and headings at 15 px) and requires it to
  fit the single-line width minus a 4 px margin: 143 px for a row, 158 px for
  a subtitle. Those widths are the tightest row, a submenu parent with an icon
  and chevron, calibrated on an iPhone 18 Pro simulator (iOS 27.2, 402 pt,
  default text size): "Send the weekly st" (143.4 px) fits and "Send the
  weekly sta" (152.3 px) wraps; the subtitle "Send the weekly status"
  (158.5 px) fits and "Send the weekly status r" (168.0 px) wraps. The page
  establishes a fit only at the calibrated size: a hidden probe span
  (`font: -apple-system-body`, a child of `<html>` outside `<body>`, so it is
  not a layer) must compute to 17 px; at any other Dynamic Type size, or
  when the page cannot measure, every menu stays on the web. A resize of the
  probe (the user changes text size while the app is open) re-gates every
  menu on the next frame. Hints are footnote paragraphs and may wrap. "Notifications
  unavailable" (166.9 px) sends the menu to the web in that error state.
- **Rows** carry `label`, optional `accessibilityLabel`, `symbol`, `detail`
  (a subtitle), `destructive`, `disabled`; a submenu adds `heading` (a section
  title) and `hint` (a footnote row) and its choices carry `selected`.
- **Action sheets** are a post plus result event rather than a `request`, so
  there is no 10 s request timeout while the user decides. A new sheet that
  replaces an open one answers the old one with `null`, and a late dismissal
  only clears the sheet whose id is visible.

## Loading

Everything the native chrome does lives in a lazy chunk outside the boot
payload: the slot store (`native-chrome-store.ts`), and in
`native-chrome-runtime.ts` the menu text measurement, slot registration,
the layer-host observer, chrome publishing, the delete action sheet, the
document classifier the gate uses, and the parser for `chrome-activate` and
`action-sheet-result` events. The bridge's boot event parser
(`parseShellToPageCoreEvent`) reads only core events and drops the rest;
the runtime reads chrome events from `subscribeRaw` with the full
`parseShellToPageEvent`.

Boot keeps a stub: `useNativeGlassChrome`, `useNativeChromeSlot`, the layer
observer and `presentNativeDeleteSheet`. `main.tsx` calls
`preloadNativeChrome()` before the first render, which starts the import
only when the handshake advertises `glass-chrome`, so browsers, desktop and
older shells never fetch it. While the import is pending, the gate passes
and each slot with a spec renders its hidden placeholder, as it does once
the chunk has loaded, so a warm reload never paints a web control. Slot
registration, the layer observer and the native delete sheet wait for the
loaded runtime; until then `presentNativeDeleteSheet` returns null and the
web delete dialog opens. Once the chunk loads, the slots register and the
glass appears; if the loaded classifier says the page is not a thread
document, the web controls come back. If the import fails, the page shows
the web controls and the web delete dialog. The failure is not cached, so
the next load request retries, and stale-chunk recovery may still find a
newer deploy and reload the page.

The runtime must not import from a route's journey chunk, or the import
waits for that whole chunk and the web controls show first. The classifier
module (`packages/client-core/src/routes/shell-routes.ts`) sits in the
thread page's journey closure, so `vite.config.ts` pins it to its own small
`shell-routes` chunk. The bundle budget measures the runtime's closure as
the `NativeChromeRuntime` route, so pulling a page chunk back in fails it.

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
  ancestor of a control, or on an out-of-flow `[data-state]` element inside
  `#root` such as the sidebar drawer, schedules a publish. After every
  publish the store checks `document.getAnimations()`: while any running
  animation with a finite end targets such an element, it re-measures on the
  next frame, and it stops when none remain. Motion inside body portals and
  plugin overlay hosts is not followed: the cover rule below hides the glass
  for as long as they show anything. The store keeps no per-element motion state, so removed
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
- Covers are blanket. While any direct child of `<body>` other than `#root`
  (a portal), or any child of a plugin overlay host, is present, every glass
  item is hidden and `<html>` gets `data-native-chrome-covered`, whatever the
  child's size, position, opacity, transform or transition. Only removing it
  (an empty host) or an explicit closed state restores the glass: `hidden`,
  `inert`, `aria-hidden="true"`, `data-state="closed"`, `display: none` or
  `visibility: hidden`. `display: contents` wrappers are looked through, so
  the host's empty idle wrappers do not count. Those closed states are what
  bb's persistent drawers and the right-panel shelf use while they stay
  mounted after closing; without them the glass would never return. The
  placeholders show as the web header (`[data-native-chrome-covered]
  &:opacity-100`), so a sheet, dialog or popover, including one that fades or
  slides in after a delay, never sits under or beside a live glass button.
  Portals and hosts are observed for child, class, style, `hidden`, `inert`,
  `aria-hidden` and `data-state` changes.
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
- Tested: VoiceOver reading order and double-tap activation (Thread actions
  opens the web menu) on iOS 27.2. Not yet tested: Voice Control and Switch
  Control.

## Action sheets

Phase 1 presents the native delete sheet only on a document the classifier
places as `thread`. Deleting from Home or any other route uses the web
confirm dialog, and a sheet posted from anywhere else is answered with
`null`.

## Fallback

- Shell without `glass-chrome` (older app, Android, iOS < 26): the page
  renders the web buttons, web menu and web confirm dialog.
- Browser and desktop: no native shell, same web components.
- A menu over the limits stays on the web behind a glass button.
- If the native chrome chunk fails to load, the gate turns off and the
  page shows the web controls and the web delete dialog.
- A shell bundle without the overlay renders nothing; the platform-default
  `NativeChromeOverlay.tsx` reports the feature unsupported.

## Phase 2 outline

- Composer bar and its send/attach buttons as native glass, with keyboard
  tracking driven by the native keyboard frame instead of `visualViewport`.
- Native sheets filled from plugin data (SwiftUI `Form`/`List`) for pickers
  such as model, project and environment.
- Glass chrome on other routes, a bottom toolbar, and context menus on
  timeline rows.
