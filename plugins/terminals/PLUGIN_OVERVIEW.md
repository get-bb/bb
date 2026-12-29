bb's terminals: in threads, on the New thread screen, in the panels of other plugins, and in the setup guide.

## What you get

- Colors and font from your bb theme, drawn with WebGL when the browser has it.
- Links: web addresses, and file paths that open in bb at their line.
- Find in the output, copy on select, and "Add to chat" on a selection.
- A key bar with Esc, Tab, Ctrl and arrows on touch screens.

## How it works

bb runs the shells and shows the tabs. This plugin keeps the list of terminals in its own database: their titles, their states, and the thread or environment of each. It also draws them, through `ctx.shell.terminalRenderer.add` with [xterm.js](https://xtermjs.org).

With this plugin off, bb has no terminals. Shells that are already running keep running, and come back when you turn it on again. bb still closes the ones of a thread that you delete.

Switch how a terminal looks under Settings → Appearance → Terminal. If this one crashes while it draws, bb offers to restart it. If the one you installed crashes, this one takes over.

## Make your own

To change how a terminal looks, copy `plugins/terminals`, change its id, delete `server.ts`, `list.ts`, `store.ts` and the `bb.server` line, and edit `src/TerminalView.tsx`. Keep them to change the list too, and choose your copy with `bb plugin use terminals <plugin-id>`. The copy builds outside bb's repository: it uses only the published plugin API, npm packages and bb's registry components. A terminal you install wins over this one under Automatic.
