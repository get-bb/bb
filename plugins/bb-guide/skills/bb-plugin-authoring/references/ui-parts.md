# Components and hooks from services

## Use bb's

bb's components and hooks are in its services. Add the service to `inject` of your
app entry, and use them from the contract:

```tsx
import { Device, Ui, Workspace } from "@get-bb/plugin";
import { definePlugin, useService } from "@get-bb/plugin/app";

function Note({ text }: { text: string }) {
  const { projectId } = Workspace.usePlace();
  const device = useService(Device);
  return (
    <>
      <Ui.Markdown content={text} />
      <button onClick={() => void device.copyToClipboard({ text })}>
        <Ui.Icon name="Copy" /> Copy from {projectId}
      </button>
    </>
  );
}

export default definePlugin({ inject: [Device, Ui, Workspace], apply() {} });
```

| Service        | Components and hooks for                                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `Ui`           | text, files, icons and lists: `Markdown`, `Diff`, `SourceCode`, `FilePreview`, `Icon`, `InfoList`, `useCodeTheme`             |
| `Workspace`    | where the person is: `usePlace`, `usePanel`, `usePanelTabs`, `useTabTarget`, `useEnvironment`, `useBranches`                  |
| `Composer`     | the draft and ready composers: `useCurrent`, `useActive`, `useAll`, `NewThreadComposer`, `ProviderModelPicker`                |
| `ComposerView` | a composer of your own: `ComposerRoot`, `useBox`, `useContributions`, `useMentionSearch`                                      |
| `ThreadsView`  | threads: `ThreadChat`, `ThreadTitle`, `ThreadStatusGlyph`, `ThreadActionsMenu`, `useSidebar`, `useActions`, `useStorageFiles` |
| `Shell`        | the window: `useSettings`, `useNavigation`, `useShortcut`, `useConnection`, `useServers`, `usePluginId`                       |
| `Navigate`     | `useCanOpenFile`                                                                                                              |

These run as your plugin: `Shell.useSettings()` returns your settings. Your editor
lists the rest when you type `Ui.` and the others.

`Device` has calls for the person's device: `copyToClipboard`, `saveFile` and
`showErrorToast`. `@get-bb/plugin/ui` has the types, and functions that need nothing
from bb, such as `lazy` and `resolveThreadStatus`.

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
