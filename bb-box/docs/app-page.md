# An app's page

An app's page is a web page the shell shows in a frame beside its rail (protocol page 4). It
looks like the shell, light or dark as the shell is, when it is drawn with:

- **`@bb-box/ui`**: `UiProvider` (Astryx with bb box's theme, BB's look: its colors light and
  dark, Inter at 13px, its radii, shadows, code colors and controls; [restyle.md](restyle.md))
  and the pieces for the layout a theme cannot carry, from the approved design:
  - a page: `Sheet` (the canvas, flat), `Page` (a 48px header with its title and actions, then a
    728px column with a line under the title), `Section` (BB's 13px section head, with an
    action at its end); for a view of one's own, `View`, `ViewHeader` and `Column`;
  - cards of rows: `Card` (bordered; `muted` tints it), `Group` (a card under a small label),
    `Row` (a setting: a mark before it, a line on it, what can be done on the right, and what
    belongs under it), `ListRow` (one thing of a list, with marks, lines, actions and a menu),
    `UnderRow` (a line that belongs to the row above), `EmptyRow` (what a group says while it is
    empty), `Note` (BB's tinted note), `MetaLine` and `MetaDot` (a row's facts, a dot for on or
    off);
  - an app's sidebar: `SidebarLayout`, `Sidebar` (a row at its top, sections that scroll, a part
    pinned under them, a foot), `SidebarSection` and `SidebarLabel`, `SidebarLink` (a 28px row,
    the open one filled, with a thread's status at its end), `Shelf` (a pinned shelf that
    unfolds upward, as Archived), `WorkspaceFoot` (the workspace's row, to the app's settings);
  - a thread's status as BB draws it: `ThreadStatusGlyph`, `ThreadStatusSlot`,
    `threadIndicator` (the one state a row shows, by BB's order) and `threadIndicatorLabels`;
  - `CardGrid` and `AppCard` (an app's card); the rail's parts, `Rail`, `RailGroup`,
    `RailMark` and `RailEntry`, for the shell;
  - `Mark` (BB's quiet tag beside a name), `CopyLine` (a command or a link, with Copy),
    `Refusal` (what was refused, where it happened);
  - `ConfirmDialog` (the question before something is undone) and `TaskDialog` (a dialog with
    a task in it: fields, and buttons at the foot).

  Most pieces put `data-*` attributes on their element, for a page's tests. Everything else
  is Astryx's own component, imported from `@astryxdesign/core/<Name>` (its docs:
  `node_modules/@astryxdesign/core/docs.mjs`), drawn by the theme as BB draws it: `Button`
  (`secondary` is BB's outline), `IconButton`, `MoreMenu`, `TextInput`, `Switch`, `Badge`,
  `Avatar`, `Tooltip`, `CodeBlock`. `pnpm gallery` in `packages/ui` shows every piece at once.
  A page that draws with Astryx but not with `UiProvider` (Agents') takes the theme alone:
  `bbTheme` from `@bb-box/ui/theme` into Astryx's `Theme`, and `@bb-box/ui/theme.css` (and
  `@bb-box/ui/pieces.css` for the pieces).

- **`@bb-box/app-kit/react`**: `SessionProvider` and the hooks `useSession`, `useTheme`,
  `useConnection`, `useBackend`, `useCall`, `useLive` and `useMembers`, over
  `@bb-box/app-kit/frontend` (`connect`, calls, subscriptions, `navigate`, `open`).

`apps/hello` is the smallest one; `apps/machines` is a whole app's. A third app's page is these
files.

`package.json` (the versions are the workspace catalog's, so there is one Astryx and one React):

```json
{
  "scripts": { "build": "vite build" },
  "dependencies": {
    "@astryxdesign/core": "catalog:",
    "@astryxdesign/theme-neutral": "catalog:",
    "@bb-box/app-kit": "workspace:*",
    "@bb-box/ui": "workspace:*",
    "@stylexjs/stylex": "catalog:",
    "react": "catalog:",
    "react-dom": "catalog:"
  },
  "devDependencies": {
    "@types/react": "catalog:",
    "@types/react-dom": "catalog:",
    "@vitejs/plugin-react": "catalog:",
    "vite": "8.4.0"
  }
}
```

`app.json` names the built page: `"frontend": { "dir": "dist" }`.

`vite.config.ts` (the platform serves the app's files from `/apps/<app-id>/`):

```ts
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({ base: "/apps/notes/", plugins: [react()] });
```

`index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`src/main.tsx`:

```tsx
import { Button } from "@astryxdesign/core/Button";
import { connect } from "@bb-box/app-kit/frontend";
import { SessionProvider, useCall, useTheme } from "@bb-box/app-kit/react";
import { ListRow, Group, Page, Sheet, UiProvider } from "@bb-box/ui";
import { createRoot } from "react-dom/client";
import type { NotesApi } from "./api.ts";

const bb = await connect();
// A client is made once, outside the components.
const notes = bb.api<NotesApi>("app.example.notes");

function Notes() {
  const list = useCall(notes, "list", {});
  return (
    <UiProvider mode={useTheme()}>
      <Sheet>
        <Page title="Notes">
          <Group title="Yours" list>
            {list.data?.notes.map((note) => (
              <ListRow
                key={note.id}
                name={note.title}
                end={
                  <Button
                    size="sm"
                    label="Open"
                    onClick={() => bb.navigate(`/n/${note.id}`)}
                  />
                }
              />
            ))}
          </Group>
        </Page>
      </Sheet>
    </UiProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <SessionProvider session={bb}>
    <Notes />
  </SessionProvider>,
);
```

What to know:

- **Light and dark** follow the shell (the person's Appearance), not the frame's own
  `prefers-color-scheme`; for the first paint, `index.html` reads the shell's theme from the
  frame's address (Machines' does; page 4, "Light and dark"): `useTheme()`
  into `UiProvider`'s `mode`. Draw with the theme's tokens (`var(--color-text-primary)`, ...),
  which are light-dark() pairs, and BB's own for its chrome (`--bb-sidebar`, `--bb-border-seam`,
  `--bb-muted-foreground`, ...). No blue: BB is gray.
- **A sheet**: the shell shows an app's frame edge to edge beside the rail. `Sheet` is the
  canvas under a page, flat, as BB's: no gap, no border, no shadow. An app with things to list
  beside its page draws a `SidebarLayout` (a `Sidebar`, then a `View`); one with none (Machines)
  draws its `Page` alone.
- **Reading**: `useCall(client, operation, input)` gives `{ data, error, loading, reload }`.
  `useLive(client, topic, key, read, apply)` subscribes, then reads, applies each event, and
  reads again when events were missed. A change is a plain `await client.call(...)` in a
  handler; say its refusal where it happened (`<Refusal>{error.message}</Refusal>`).
- **Calling off, and leaving**: `client.call(op, input, { signal })` is called off with its
  signal and rejects with an `AbortError` (a read overtaken by the person's next step, say).
  `{ keepalive: true }` sends a call that must leave even if the page goes now, as a write made
  on `pagehide`; past about 64 KB in flight it is sent without keepalive (protocol page 4).
- **People**: `useMembers()` gives everyone in the workspace, read again when the frame has the
  focus back (a frame is not told when the list changes): names for ids, a list to share with.
- **Asking first**: `ConfirmDialog` with an `onConfirm` that returns a promise: busy while it
  runs, closed when it is done, its refusal said in the dialog when it fails. A task (rename,
  share) is a `TaskDialog`: give `onSubmit` and it is a form, so Enter does it. A toast is
  Astryx's: `useToast()` from `@astryxdesign/core/Toast`.
- **Moving**: within the app, keep the route in memory and tell the shell with `bb.navigate`
  (follow `bb.onNavigate` for Back and Forward); to another app, `bb.open("machines", "/pair")`.
- **Nothing kept in the browser**: no cookies, `localStorage` or IndexedDB in a frame (protocol
  page 4). Whatever is worth keeping goes to the app's backend.
