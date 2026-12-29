# Replace a part of bb with `@get-bb/plugin`

A plugin can draw bb's composer, thread list and navigation itself. The person
picks which one bb shows in Settings → Appearance. When yours is the only one that
they installed, bb shows it right away
([how bb chooses](exclusive-slots.md)). When it crashes, bb's own part takes
over until they press Reload.

| Part               | Add it to                 | Pick                         |
| ------------------ | ------------------------- | ---------------------------- |
| Composer           | `composer.renderer`       | `composer.provider`          |
| Thread list        | `threadsView.list`        | `sidebar.threadListProvider` |
| Navigation         | `shell.sidebarNavigation` | `sidebar.navigationProvider` |
| A part of a plugin | a replaceable slot        | `pluginPart.byName`          |

While you build one, pick it with
`bb settings ui set composer.provider <plugin>/<id>`.

## The composer

bb keeps the draft, sends it and shows errors. Your component draws the box and
tells bb how to reach its editor. This one is a plain text box:

```tsx
import { Composer } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import {
  ComposerRoot,
  useComposer,
  useComposerContributions,
  useComposerRenderer,
  type ComposerEditor,
} from "@get-bb/plugin/ui";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useRef, useState } from "react";

function PlainComposer() {
  const composer = useComposer();
  const { input, inputLocked, dispatchAppCommandKey } = useComposerRenderer();
  const others = useComposerContributions();
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [popup, setPopup] = useState<string | null>(null);
  const shown = others.popups.find(({ key }) => key === popup);

  const editor: ComposerEditor = {
    state: { layout: "expanded" },
    insertAtCursor({ text }) {
      if (!box.current) return false;
      const { selectionStart, selectionEnd } = box.current;
      composer.replace((draft) => ({
        text:
          draft.text.slice(0, selectionStart) +
          text +
          draft.text.slice(selectionEnd),
        mentions: [],
      }));
      return true;
    },
    focus() {
      box.current?.focus();
      return document.activeElement === box.current;
    },
    focusEnd() {
      box.current?.focus();
      box.current?.setSelectionRange(
        composer.text.length,
        composer.text.length,
      );
    },
    acceptsThreadDrop: () => false,
    insertDroppedThreads() {},
    openPopup(pluginId, popupId) {
      const found = others.popups.find(
        (item) => item.pluginId === pluginId && item.popup.id === popupId,
      );
      setPopup(found?.key ?? null);
      return found !== undefined;
    },
    closePopup() {
      setPopup(null);
      return popup !== null;
    },
    isPopupOpen: () => popup !== null,
  };

  return (
    <div ref={root}>
      <ComposerRoot rootRef={root} editor={editor} />
      {input.destination}
      {shown ? (
        <others.Popup contribution={shown} onClose={() => setPopup(null)} />
      ) : null}
      <textarea
        ref={box}
        aria-label="Message"
        value={composer.text}
        readOnly={inputLocked}
        placeholder={input.placeholder}
        onChange={(event) =>
          composer.replace({ text: event.target.value, mentions: [] })
        }
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && popup !== null) {
            setPopup(null);
          } else if (dispatchAppCommandKey(event.nativeEvent)) {
            event.preventDefault();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            composer.submit().catch(() => {});
          }
        }}
      />
      <Menu.Root modal={false}>
        <Menu.Trigger aria-label="Add">+</Menu.Trigger>
        <Menu.Portal>
          <Menu.Content>
            {others.plusMenuItems.map((item) => (
              <others.MenuEntry
                key={item.key}
                kind="plus"
                contribution={item}
              />
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <others.Actions />
      {input.executionControls}
      {composer.isRunning ? (
        <button type="button" onClick={input.submission.onStop}>
          Stop
        </button>
      ) : null}
    </div>
  );
}

export default definePlugin({
  inject: [Composer],
  apply({ composer }) {
    composer.renderer.add({
      id: "plain",
      title: "Plain composer",
      component: PlainComposer,
    });
  },
});
```

What to keep in mind:

- **Always show `input.destination`.** It says where Enter sends when that isn't
  this thread.
- **Put `MenuEntry` in a `Menu.Content`** of `@radix-ui/react-dropdown-menu`. bb
  shares that package with plugins. Outside of a menu an entry can't draw.
- **Closing a popup with Escape is up to you.** The popup itself calls `onClose`.
- **A mention is text with a place.** This text box drops mentions when the person
  types. To keep them, move `from` and `to` of each one that comes after the
  change, and pass them to `replace`. `useComposerMentionSearch()` finds what to
  offer after `@`.
- **Files:** `input.attachments` has the files, those that are still uploading,
  and `onAttachFiles(files)`.
- **A dropped thread** has a `threadId` and a `label`. Pass
  `{ kind: "thread", threadId, label, from: 0, to: 0 }` to `composer.insert`.
- `input.submission` says what Enter and Command+Enter do: send, queue or steer.

[The old API's page](frontend-renderer-slots.md) describes every field of `input`.
The fields have the same names here.

## The thread list and the navigation

```tsx
import { Navigate, Shell, ThreadsView } from "@get-bb/plugin";
import { definePlugin, useService } from "@get-bb/plugin/app";
import {
  SidebarNavigationIcon,
  ThreadStatusGlyph,
  ThreadTitle,
  useSidebarNavigation,
  useSidebarThreads,
  type ThreadListProps,
} from "@get-bb/plugin/ui";

function PlainList({ activeThreadId, onNavigate }: ThreadListProps) {
  const { threads } = useSidebarThreads();
  const navigate = useService(Navigate);
  return (
    <ul>
      {threads
        .filter((thread) => !thread.isHidden)
        .map((thread) => (
          <li key={thread.id}>
            <ThreadStatusGlyph indicator={thread.indicator} />
            <a
              href={thread.href}
              aria-current={thread.id === activeThreadId ? "page" : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                navigate.toThread(thread.id);
                onNavigate();
              }}
            >
              <ThreadTitle threadId={thread.id} />
            </a>
          </li>
        ))}
    </ul>
  );
}

function PlainNavigation() {
  const { items, activeItemId, actions } = useSidebarNavigation();
  return (
    <nav>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          disabled={item.isDisabled || item.isLoading}
          aria-current={item.id === activeItemId ? "page" : undefined}
          onClick={(event) =>
            actions.activate(item.id, {
              target: event.metaKey || event.ctrlKey ? "split" : "current",
            })
          }
        >
          <SidebarNavigationIcon icon={item.icon} /> {item.label}
        </button>
      ))}
    </nav>
  );
}

export default definePlugin({
  inject: [Shell, ThreadsView, Navigate],
  apply({ shell, threadsView }) {
    threadsView.list.add({
      id: "plain",
      title: "Plain list",
      component: PlainList,
    });
    shell.sidebarNavigation.add({
      id: "plain",
      title: "Plain navigation",
      placement: "list",
      component: PlainNavigation,
    });
  },
});
```

- Call `onNavigate` after you open a thread. It closes the sidebar on a phone.
- With many threads, only draw the rows on screen. `scrollElement` in
  `ThreadListProps` is the element that scrolls.
- Hidden navigation items have `isVisible: false`. Put them in a menu, so that the
  person can still reach them.
- `placement: "rail"` draws the navigation as a narrow column at the edge.
