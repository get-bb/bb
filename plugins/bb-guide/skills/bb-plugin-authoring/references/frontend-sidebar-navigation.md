# Sidebar Navigation

## Drawing the sidebar navigation

`app.slots.experimental_sidebarNavigation` draws the sidebar's navigation.
It is exclusive. bb's own Rail (`navigation/rail`, the default) and Top list
(`navigation/top-list`) come from the bundled Navigation plugin
(`plugins/navigation` in the bb repository), which uses only this slot and the
hooks below, so it is a working example and a forkable starting point. Users
pick a provider under Settings → Appearance → Navigation
(`sidebar.navigationProvider`); Automatic uses the first provider from another
plugin, or Rail when there is none (see frontend-registration.md, Exclusive
slots).

Declare where you draw with `placement`, because bb lays out the sidebar
before your bundle loads:

- `rail` — a fixed-width column on the sidebar's left edge that stays when
  the sidebar collapses. bb draws Settings at the bottom of the column; draw
  Home with `actions.goHome({ target })` and `isHomeActive`.
- `list` (the default) — the area above the thread list. bb adds Settings to
  the footer and a Back to app row to the Settings, Plugins, and Skills
  lists, and a collapse hides the whole sidebar. Draw a divider below your
  rows if your layout wants one.

Both placements keep the same macOS window frame and title-bar controls on
wide viewports. Placement does not change the position of Settings search.

Draw New thread yourself, in your component or in a `headerComponent`. The
Rail puts it in its header and leaves it out of Customize; Top list draws it
as a row that the user can reorder and hide like any other.

The component receives `isCompactViewport`, `placement`, and the deprecated
`experimental_Original`, which renders the Navigation plugin's provider for
your placement, or nothing when that plugin is disabled.

Read the items with `experimental_useSidebarNavigation()`. It returns
`{ items, activeItemId, isHomeActive, isShortcutModifierHeld, actions }`.
`items` holds New thread, Search threads, Plugins, Skills, and plugin panels
in the user's saved order, hidden ones included. Each item has an `id` (its
arrangement key, such as `__bb__/new-thread` or `<pluginId>/<panelId>`),
`label`, semantic `icon`, host `action`, `isDisabled`, `isVisible`,
`isLoading`, the contributing `pluginId` (null for bb's items), shortcut
metadata, and `badge` (a panel's `experimental_useBadge` value, or null; add
its `label` to the accessible name when you draw it). Draw hidden items in an
overflow menu so they stay reachable, and icons with
`experimental_SidebarNavigationIcon`. Show shortcut labels while
`isShortcutModifierHeld` is true.

```tsx
import {
  experimental_SidebarNavigationIcon as SidebarNavigationIcon,
  experimental_useSidebarNavigation,
  type ExperimentalSidebarNavigationItem,
} from "@get-bb/plugin-sdk/app";

function NavButton({ item }: { item: ExperimentalSidebarNavigationItem }) {
  const { activeItemId, actions } = experimental_useSidebarNavigation();
  const split = experimental_useSidebarNavigationSplit(item.id);
  return (
    <button
      type="button"
      aria-label={
        item.badge ? `${item.label}, ${item.badge.label}` : item.label
      }
      aria-current={item.id === activeItemId ? "page" : undefined}
      disabled={item.isDisabled || item.isLoading}
      {...split.splitProps}
      onClick={(event) =>
        actions.activate(item.id, {
          target: event.metaKey || event.ctrlKey ? "split" : "current",
        })
      }
    >
      <SidebarNavigationIcon icon={item.icon} />
    </button>
  );
}
```

`actions` runs host behavior: `activate(id, { target })`,
`goHome({ target })`, `setVisible(id, isVisible)`, `setOrder(ids)`,
`openCustomize()`, `openDetails(id)`, `disablePlugin(id)`,
`experimental_setSidebarOpen(open)`, and
`experimental_openInSidebar(id, { threadOpenPolicy })`.
`experimental_sidebarOpen` reports whether the collapsible sidebar body is open,
and `experimental_sidebarPanelItemId` reports which plugin panel item is hosted
in the sidebar body (`null` for the thread list). Calling
`experimental_openInSidebar(id, { threadOpenPolicy: "preserve-threads" })`
mounts a plugin nav panel in the sidebar body, expands the sidebar if collapsed,
and causes thread opens from that panel to focus an open pane, reuse a blank
`new-thread` pane, or split a new pane to the right rather than overwriting an
active thread. Visibility
and order persist to `sidebar.visiblePluginPanels` and
`sidebar.pluginPanelOrder`, so they carry over when the user switches
providers. `openCustomize()` opens bb's editor in a popover beside your
navigation once any open menu closes, and returns focus to the control that
opened it. `target` is `current`, `split`, or `tab`. `split` opens or focuses a pane, replacing the focused
pane at the pane limit. It opens a browser tab instead when the destination
cannot be a pane, splitting is disabled, the viewport is compact, or no split
layout exists. `tab` always opens a browser tab. Call `split` and `tab`
synchronously from the click; the host handles fallback without an
availability check. `goHome` accepts `current` or `tab`, where `tab` opens the
new thread screen, and `goHome()` without options navigates in place.
Actions called after your component unmounts do nothing.

`experimental_useSidebarNavigationSplit(id, options?)` works like
`experimental_useSidebarThreadSplit`: spread `splitProps` onto the item, gate
any "Open in split" affordance on `isAvailable`, and draw `layout` as a
mini-map if you want one. For a row inside a menu or popover, pass
`{ activation: "distance", onDragStart: closeMenu }`.

`experimental_useSidebarThreadSplit(threadId, options?)` accepts
`PluginSidebarThreadSplitOptions` with `dragThreadIds` in selection order,
including the current row. Multiple threads drop into a composer as separate
mentions and do not offer split or replace targets. Omit the option for a
single-thread drag.

### Bulk actions for a multi-row selection

A thread action acts on several threads at once when its registration adds
`experimental_bulkItem` next to `item`. It is pure like `item`, receives
`{ threads, data, sdk, navigate }` with two or more selected threads in list
order, and returns one action whose `run` applies to all of them, or null to
stay out of the bulk menu. `useData` receives every selected thread in
`threadIds` while that menu is open. bb's own Mark read, Pin, Archive and
Delete have bulk items; Archive and Delete confirm once for the whole
selection, count the threads that go with it but are not selected, and act
only on the topmost selected threads.

A thread list with multi-selection passes a selected row's
`experimental_ThreadActionsContextMenu` the selection as
`experimental_bulkThreads` (two or more selected threads in list order; bb
reads only their ids), its own
`inline` entries such as Clear selection, and `onEscapeKeyDown` to clear the
selection when Escape closes the menu; with fewer than two the row gets its
own thread menu. In tests, `renderSlot(..., { threadBulkActions })` sets what
that menu lists.

While plugins load, bb reserves the placement your provider last had. If the
picked provider is disabled or removed, bb falls back like Automatic; if it
crashes, bb draws its own provider for the same placement and shows one
toast. In tests, pass
`renderSlot(..., { sidebarNavigation: { items, activeItemId } })`; actions and
split drags are recorded in `inspection.sidebarNavigationCalls`.

## Sidebar header controls

A navigation can also pass `headerComponent`, rendered in the sidebar header
while that navigation is active. On wide macOS desktop windows, this row sits
below the window title bar. Elsewhere it sits between the sidebar toggle
and bb's back and forward buttons. The header belongs to the navigation, so
switching providers swaps both together; bb's Rail uses its header for New
thread. The component receives `width` (px available, updated on resize),
`controlSize` (bb's header button size, also `--bb-sidebar-control-size`;
use `--bb-sidebar-control-icon-size` for glyphs), and `isCompactViewport`.
Content is clipped to the row; on macOS empty space drags the window, while
buttons, links, and inputs do not. A crash replaces it with the header of
bb's provider for your placement. Plugins built before `headerComponent`
that call `experimental_sidebarHeader` still load: their header joins their
navigation.

```tsx
app.slots.experimental_sidebarNavigation({
  id: "icons",
  title: "Icon strip",
  component: IconRows,
  headerComponent: NewThreadHeader,
});
```

To turn your navigation on when your plugin is installed, set
`sidebar.navigationProvider` to `<plugin-id>/<slot-id>` from `bb.onInstall`
(see backend-ui-lifecycle.md); later choices in Settings stick.
Users do the same with `bb settings ui set`.

Existing plugin bundles using `activate(id, { openInSplit })` map `true`
to `target: "split"` and `false` to `target: "current"`, using the same
fallback rules. The SDK types only accept `{ target }`, so rebuilt plugins
must migrate. An explicit `target` takes precedence.
