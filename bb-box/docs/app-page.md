# An app's page

An app's page is a web page the shell shows in a frame beside its rail (protocol page 4). It
looks like the shell, light or dark as the shell is, when it is drawn with:

- **`@bb-box/ui`**: `UiProvider` (Astryx with the neutral theme, Inter, the shell's tokens and
  base styles) and the pieces the shell's and Machines' pages are made of:
  - a page: `Sheet`, `Page` (its title and a line under it), `Section`;
  - a group of rows: `Group`, `Row` (a setting with what can be done on the right), `ListRow`
    (one thing of a list, with marks, lines, actions and a menu), `UnderRow` (a line that
    belongs to the row above), `EmptyRow` (what a group says while it is empty);
  - `Mark` (a quiet state beside a name), `CopyLine` (a command or a link, with Copy),
    `Refusal` (what was refused, where it happened);
  - `ConfirmDialog` (the question before something is undone) and `TaskDialog` (a dialog with
    a task in it: fields, and buttons at the foot).

  `Page`, `ListRow` and `TaskDialog` put `data-*` attributes on their element, for a page's
  tests. Everything else is Astryx's own component, imported from `@astryxdesign/core/<Name>`
  (its docs: `node_modules/@astryxdesign/core/docs.mjs`).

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

- **Light and dark** follow the shell, not the frame's own `prefers-color-scheme`: `useTheme()`
  into `UiProvider`'s `mode`. Draw with the theme's tokens (`var(--color-text-primary)`, ...),
  which are light-dark() pairs, and no blue: the neutral theme's tints.
- **A sheet**: the shell shows an app's frame edge to edge beside the rail. `Sheet` draws the
  surface the shell's own pages have, in the same gap; an app that draws its own chrome (Do
  Code: a sidebar beside a sheet) leaves it out.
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
