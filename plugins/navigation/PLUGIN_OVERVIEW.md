bb's sidebar navigation, as a plugin.

## What you get

- **Rail**: icons on the sidebar's left edge for Home, Plugins, Skills, Automations, and every plugin panel, with New thread in the sidebar header. The rail stays when the sidebar collapses.
- **Top list**: the same destinations as labeled rows above the thread list, with New thread as a row and a mini-map when a panel is open in a split.
- Hidden destinations live under **More**. Right-click any destination, or use its options button in Top list, to open it in a split, view its plugin's details, hide it, or disable its plugin.
- Panel badges: counts, short text, and dots in neutral, warning, or critical tones.
- A secondary view can temporarily replace New thread in Rail or the destinations in Top list with a back button and a view title. In Archived the back button returns to the thread list. The sidebar history arrows hide until you return; keyboard history shortcuts are unchanged.

## How it works

Both layouts draw bb's navigation model through the plugin SDK. Order and visibility are bb settings (`sidebar.pluginPanelOrder` and `sidebar.visiblePluginPanels`), so they carry over when you switch layouts or install another navigation plugin. **Customize navigation** opens bb's own editor. Pick a layout under Settings → Appearance → Navigation, or with `bb settings ui set sidebar.navigationProvider navigation/top-list`.
