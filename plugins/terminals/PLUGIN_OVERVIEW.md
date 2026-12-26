The inside of bb's terminals: in threads, on the New thread screen, in the panels of other plugins, and in the setup guide.

## What you get

- Colors and font from your bb theme, drawn with WebGL when the browser has it.
- Links: web addresses, and file paths that open in bb at their line.
- Find in the output, copy on select, and "Add to chat" on a selection.
- A key bar with Esc, Tab, Ctrl and arrows on touch screens.

## How it works

bb starts the shell, keeps the connection and shows the tabs. This plugin draws one terminal at a time through `ctx.shell.terminalRenderer.add` with [xterm.js](https://xtermjs.org), and sends back what you type.

Switch terminals under Settings → Appearance → Terminal. With this plugin off, or when it crashes, bb draws its built-in terminal.

## Make your own

Copy `plugins/terminals`, change its id, and edit `src/TerminalView.tsx`. The copy builds outside bb's repository: it uses only the published plugin API, npm packages and bb's registry components. A terminal you install wins over this one under Automatic.
