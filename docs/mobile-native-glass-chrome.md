# Native Liquid Glass chrome on iPhone (phase 1)

The iPhone app is a WebView around the web app. On iOS 26+ the shell can draw
real Liquid Glass controls over the page for chrome that does not scroll:
the thread screen's floating buttons, its thread menu, and confirmation action
sheets. The page keeps owning layout, state and behavior; the shell only draws
and reports taps. Browsers, desktop and older shells keep the web controls.

## Capability

The shell adds `glass-chrome` to the handshake `capabilities` only when
`expo-glass-effect` reports both `isLiquidGlassAvailable()` and
`isGlassEffectAPIAvailable()`. `MOBILE_BRIDGE_VERSION` is 7. A page uses native
chrome when the capability is present and the viewport is compact
(`useNativeGlassChrome()`). Without it, nothing changes on the page.

## Bridge messages

Schemas live in `packages/mobile-bridge/src/chrome.ts`.

| Direction    | Message                                                 | Purpose                                                                                                                     |
| ------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| page → shell | `{type: "chrome", snapshot}`                            | Full list of items: `{revision, colorScheme, items[]}`; each item is `{id, label, symbol, frame, hidden, disabled?, menu?}` |
| shell → page | `{type: "chrome-activate", revision, itemId, entryId?}` | A button tap (no `entryId`) or a menu pick                                                                                  |
| page → shell | `{type: "action-sheet", sheet}`                         | `{id, title?, message?, entries[]}`, fire-and-forget                                                                        |
| shell → page | `{type: "action-sheet-result", id, entryId \| null}`    | The pick, or `null` on cancel                                                                                               |

- Snapshots are whole, deduplicated by content, and carry an increasing
  `revision`. The shell drops older revisions. An empty `items` list clears
  the overlay; the shell also clears it on page load and content-process
  termination.
- Menus are sections of entries; an entry may hold one level of `children`
  (a submenu). Entry ids are positional per revision, and the page keeps the
  handlers of the last 8 revisions, so a pick that races a republish still
  reaches the handler the user saw.
- Symbols are SF Symbol names validated by `^[a-z0-9.]+$`; ids by
  `^[A-Za-z0-9_.:/-]+$`. At most 16 items and 32 sheet entries.
- The action sheet is a post plus result event rather than a `request`, so it
  is not subject to the 10 s request timeout while the user decides.

## Layout sync

- The page registers a slot per control (`useNativeChromeSlot(id, spec)`) and
  renders an invisible placeholder (`opacity-0`, `aria-hidden`,
  `tabIndex=-1`) where the web button was. The placeholder keeps the web
  layout identical in both modes.
- `measureChromeSlot` reads `getBoundingClientRect()` and subtracts the
  `visualViewport` offset, so frames are in the WebView's visible coordinate
  space. The WebView is full screen and the page already pads for the safe
  area, so no extra safe-area math is needed natively.
- The store republishes in one `requestAnimationFrame` after: size changes
  of each placeholder (the shared `observeSharedResize`), DOM mutations that
  toggle `inert`, `hidden`, `data-state` or drawer state, window and `visualViewport` resize/scroll
  (keyboard), CSS transitions and animations (re-measured each frame for
  700 ms), visibility changes, and the shell's `resume` and `safe-area`
  events.
- The native side centers a 36–44 pt circle on each frame.

## Hit-testing

- The overlay is a `box-none` container: only the glass controls take
  touches; everything else falls through to the WebView.
- A slot is `hidden` when its placeholder is detached, off screen, under an
  `inert` ancestor, or covered: `document.elementFromPoint` at the frame's
  center must return the placeholder or a descendant. That hides the glass
  when a drawer, dialog or popover covers its spot.
- A button tap calls `element.click()` on the placeholder, so existing web
  handlers (Radix popovers, drawers, route changes) run unchanged.

## Plugin path

Plugins use the existing `app.slots.experimental_threadAction`. A
`placement: "header"` action becomes a glass toolbar button; a menu action
becomes a native menu row; `choices` become a native submenu with a checkmark
on the selected choice. `PluginThreadAction.experimental_sfSymbol` picks the
SF Symbol; without it the Lucide icon maps through `SF_SYMBOL_BY_ICON`, and
falls back to `circle`. Core's own thread actions are registrations on the
same slot (core's Copy link sets `experimental_sfSymbol: "link"`), and the
native thread menu is built from the same `useThreadActionMenuGroups` as the
web menu. Core's sidebar toggle, right-panel toggle and thread menu button are
not thread actions; they register through the same internal slot store that
renders plugin header actions.

## Press feedback

Glass buttons use `glassEffect` with `interactive: false` and an `Image`
with `onTapGesture` instead of a SwiftUI `Button`, so pressing one neither
lights the glass nor dims the glyph. The `…` button is a system `Menu`, which
opens on touch-down. Menu rows are drawn by iOS: long labels wrap to a second
line, and `lineLimit` does not apply inside a system menu.

## Accessibility

- Native controls carry `accessibilityLabel` from the item label and the
  button trait (the menu is a pop-up button); menu rows are native menu items
  with roles (destructive) and selection.
- Placeholders are `aria-hidden` and unfocusable, so the accessibility tree
  holds each control once, from the native layer.
- Untested: VoiceOver swipe order. The overlay is a sibling of the WebView,
  so its controls may be read before or after the page instead of in visual
  order.

## Fallback

- Shell without `glass-chrome` (older app, Android, iOS < 26): the page
  renders the web buttons, web menu and web confirm dialog.
- Browser and desktop: no native shell, same web components.
- A shell bundle without the overlay renders nothing; the platform-default
  `NativeChromeOverlay.tsx` reports the feature unsupported.

## Phase 2 outline

- Composer bar and its send/attach buttons as native glass, with keyboard
  tracking driven by the native keyboard frame instead of `visualViewport`.
- Native sheets filled from plugin data (SwiftUI `Form`/`List`) for pickers
  such as model, project and environment.
- Tab or bottom toolbar for top-level navigation, and context menus on
  timeline rows.
- A VoiceOver ordering fix (accessibility container ordering across the
  overlay and WebView).
