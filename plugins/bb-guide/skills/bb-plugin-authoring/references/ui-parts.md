# Components and hooks from other plugins

## Share yours

Other plugins can draw your components and call your hooks:

```tsx
import { component, defineService, reactHook } from "@get-bb/plugin";

export const NotesParts = defineService(
  "notes/parts",
  {
    NoteChip: component<{ noteId: string }>(),
    useNote: reactHook<(noteId: string) => Note | null>(),
  },
  { on: "app" },
);

// Your app entry
export default definePlugin({
  provides: [NotesParts],
  apply(ctx) {
    ctx.provide(NotesParts, { NoteChip, useNote });
  },
});
```

Another plugin lists `NotesParts` in `inject` and uses them from the contract:

```tsx
function Row({ noteId }: { noteId: string }) {
  const note = NotesParts.useNote(noteId);
  return note && <NotesParts.NoteChip noteId={noteId} />;
}
```

- **They run as your plugin,** with your services, settings and styles.
- **What the other plugin passes in still runs as theirs,** such as `children` or an
  element in another prop. Don't take a function that returns elements: what it
  returns would run as your plugin.
- **When your component crashes, the rest of their screen stays,** and bb names your
  plugin. An error in a hook reaches the component that called it.
- **Use them from the contract, not from `useService`.** React needs a hook to be the
  same function on every render.
- **Load a large component with `lazy`,** so that it isn't part of your first file.
