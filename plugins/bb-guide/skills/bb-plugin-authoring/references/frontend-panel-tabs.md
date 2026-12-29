# Open side panel tabs

`experimental_usePanelTabs()` lists the tabs open in the side panel of the
surface the component renders in, following live changes: the same list and
order bb's tab strip shows, on the thread view, plugin pages, the New thread
screen and the Plugins browse page. It returns `{ open, selectedKey, tabs }`;
each tab is `{ key, title, status, closable, detail }`, where `detail` says
what it shows: `info`, `file` (`path`), `browser` (`url`), `terminal`
(`terminalId`), `new-tab`, `plugin` (`pluginId`, the tab's
`ExperimentalTabReference`, and action `params`), or `plugin-details`
(`pluginId`). A key identifies a tab only while it is open; do not store it.
Code that is not a component, such as a command or thread action, reads the
same list once with `ctx.panel.getTabs()`, from the focused
surface for commands.

Act on a tab with the panel controller from `experimental_useAppPanel()`:
`selectTab(key)` selects it and reveals the side panel, and `closeTab(key)`
closes it as its close button does, so closing a terminal's tab ends the
terminal. Both return false for a key that is not open, and `closeTab` for a
tab without a close button. `experimental_PanelTabIcon` draws the icon bb's
strip shows for a key.

```tsx
import {
  experimental_PanelTabIcon as PanelTabIcon,
  experimental_useAppPanel,
  experimental_usePanelTabs,
} from "@get-bb/plugin-sdk/app";

function OpenTerminals() {
  const { tabs, selectedKey } = experimental_usePanelTabs();
  const panel = experimental_useAppPanel();
  return tabs
    .filter((tab) => tab.detail.kind === "terminal")
    .map((tab) => (
      <button
        key={tab.key}
        aria-pressed={tab.key === selectedKey}
        onClick={() => panel.selectTab(tab.key)}
      >
        <PanelTabIcon tabKey={tab.key} /> {tab.title}
      </button>
    ));
}
```

## Tabs that change while open

An action tab (`availability: "action"`) can keep its strip entry current and
clean up after itself:

```tsx
app.slots.experimental_tab({
  id: "build",
  title: "Build",
  icon: "Zap",
  context: { kind: "thread" },
  availability: "action",
  component: BuildTab,
  usePresentation({ params }) {
    const build = useBuild(params);
    return { title: build?.name, status: build?.done ? "done" : null };
  },
  async onClose({ params }) {
    await stopBuild(params);
  },
});
```

- `usePresentation` is a hook that returns `{ title?, status?, icon? }` for one
  open instance. bb runs it also while another tab is showing or the panel is
  closed, so read only what the strip needs. An omitted title keeps the one the
  tab was opened with. If the hook throws, the tab goes back to that title until
  the plugin reloads.
- `onClose` runs after the user or `closeTab` closes an instance. When it
  rejects, bb puts the tab back. It does not run when bb drops the tab itself or
  while the plugin is not loaded, and "Reopen closed tab" skips these tabs.
- `openTab({ tab, key, params, title })` identifies the instance by `key`
  instead of its params: the same key focuses the open tab and gives it the new
  params and title. The key and params are saved with the tab.

## One tab for every side panel

An action tab with `context: { kind: "panel" }` is offered in the New tab page
of threads, the New thread screen and every plugin's pages, not only your own:

```tsx
app.slots.experimental_tab({
  id: "shell",
  title: "Start shell",
  icon: "Zap",
  context: { kind: "panel" },
  availability: "action",
  component: ShellTab,
  launcher: { command: "start-shell", trailing: MachinePicker },
  async run({ surface, panel }) {
    const shell = await startShell(surface.location);
    panel.openTab({
      tab: { id: "shell", context: { kind: "panel" }, availability: "action" },
      key: shell.id,
      params: { shellId: shell.id },
    });
  },
});
```

- The component, `run`, `useVisible`, `usePresentation` and `onClose` get
  `surface` instead of `threadId` or `subPath`. Its `kind` is `"thread"`
  (`threadId`, `environment`), `"new-thread"` (`projectId`, null without a
  project) or `"plugin-page"` (`pluginId`, `panelId`, `subPath`).
- `surface.location` says where work the tab starts should run: `{ kind:
  "environment", environmentId }`, or on the New thread screen `{ kind: "host",
  hostId, path }` before an environment is picked (`path` is the project's
  folder there, or null). It is null when nothing is picked and on plugin pages.
- The tab keeps running while the user moves inside one plugin page, and
  `surface` follows what they pick on the New thread screen, so save what an
  instance belongs to in its `params`.
- A `panel` tab cannot share its id with another action tab or New thread panel
  action of your plugin.

`launcher` works on every action tab. `command` is the id of one of your
plugin's commands, whose shortcut the New tab row shows, and `trailing` is a
component drawn at the end of the row with the same props as `useVisible`.

## Test the calls

In `renderSlot`, pass `experimental_panelTabs` to set what the hook returns;
`selectTab` and `closeTab` calls are logged in `experimental_panelCalls`.
