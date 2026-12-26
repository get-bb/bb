# Renderer and action slots

- `experimental_sourceCodeRenderer` / `experimental_diffRenderer` →
  replace bb's source or diff renderer everywhere it draws supplied content:
  the native file preview, timeline file diffs, the environment diff panel's
  file bodies, and every plugin calling the host components. Registration:
  `{ id, title, description?, component }`. Each slot is **exclusive** (see
  exclusive-slots.md); the picks are
  `sourceCode.provider` and `diff.provider`, synced across the user's
  devices, and `__builtin__` keeps bb's renderer. A crashing replacement
  falls back to bb's renderer. There are no
  scope or extension filters on the registration, so conditional behavior
  belongs in the component. Source props:
  `{ content, path, overflow, highlightedLines, Original }`;
  diff props:
  `{ patch, path, view, overflow, showLineNumbers, experimental_fullFileContents,
  Original }`. `experimental_fullFileContents` is either
  `{ old: { path, content }, new: { path, content } }` or `null`; a replacement
  can use those complete UTF-8 sides to implement context expansion.
  Every value is already resolved. Render `Original` (bb's
  renderer, bound to this call) to delegate without re-entering resolution —
  behind a plugin setting, by language, over a size threshold:

  ```tsx
  app.slots.experimental_diffRenderer({
    id: "compact",
    title: "Compact diffs",
    component: ({ patch, path, Original }) =>
      patch.length > 20_000 ? (
        <Original />
      ) : (
        <MyDiff patch={patch} path={path} />
      ),
  });
  ```

  Experimental: see `docs/api_to_audit.md`.

- `experimental_browserRenderer` → draw what is around the web page of a
  Browser tab: the address, the buttons, the search, and what an empty tab or
  an error shows. bb keeps the tabs and the page. Browser tabs need the desktop
  app. Registration: `{ id, title, description?, component }`. **Exclusive**
  (see exclusive-slots.md); the pick is `browser.provider`, and `__builtin__`
  draws bb's own browser, which also takes over when the component crashes.
  Props: `{ threadId, tabId, page, PageView, ToolbarActions, autoFocusAddress,
  onAutoFocusAddressHandled, findRequest, find, recentPages, clearRecentPages,
  shortcuts, navigate, openInNewTab, goBack, goForward, reload, stop,
  openExternal }`. Draw `PageView` once, in a flex column: bb puts the page
  there. The page is a native view above bb, so nothing you draw can cover it.
  The children of `PageView` show when there is no page to see:

  ```tsx
  app.slots.experimental_browserRenderer({
    id: "plain",
    title: "Plain browser",
    component: ({ page, PageView, navigate, goBack }) => {
      const [address, setAddress] = useState("");
      return (
        <div className="flex h-full flex-col">
          <button type="button" disabled={!page.canGoBack} onClick={goBack}>
            Back
          </button>
          <input
            aria-label="Address"
            placeholder={page.url}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && navigate(address)}
          />
          <PageView>{page.error ?? "Type an address."}</PageView>
        </div>
      );
    },
  });
  ```

  Experimental: see `docs/api_to_audit.md`.

- `experimental_terminalRenderer` → draw the inside of bb's terminals: the
  text, cursor, selection, links and search. bb keeps the tabs, the shell and
  the connection, and shows its own message for a terminal that is starting or
  gone. Registration: `{ id, title, description?, component, preload? }`; bb
  calls `preload` when the user opens a panel that can hold terminals.
  **Exclusive** (see exclusive-slots.md); the pick is `terminal.provider`, and
  `__builtin__` draws the terminal built into the app, which also takes over
  when the component crashes. bb's own terminal is the bundled
  `plugins/terminals` plugin; copy it to make your own.
  Props: `{ session, isOpen, autoFocus, onAutoFocusHandled, findRequest,
  copyOnSelect, appearance, connect, dispatchAppCommandKey, openUrl, openFile,
  addToChat, onTitleChange, tapFeedback }`. Call `connect` once per `session.id`
  and close the connection when it changes. bb reconnects by itself, splits
  large input, and drops the replies that old output asks for. `onOutput`
  can take a second argument, `drawn`: call it when a slow renderer has drawn
  the piece, so that bb holds a fast program back and typing waits. Offer
  each key to `dispatchAppCommandKey` that the shell doesn't need, so that bb's
  shortcuts work inside the terminal:

  ```tsx
  app.slots.experimental_terminalRenderer({
    id: "plain",
    title: "Plain terminal",
    component: ({ session, appearance, connect }) => {
      const [text, setText] = useState("");
      useEffect(() => {
        const decoder = new TextDecoder();
        const connection = connect({
          cols: 80,
          rows: 24,
          onOutput: (data, drawn) => {
            setText((old) => old + decoder.decode(data, { stream: true }));
            drawn();
          },
          onReset: () => setText(""),
          onNotice: (line) => setText((old) => old + line + "\n"),
          onStateChange: () => {},
        });
        return () => connection.close();
      }, [connect, session.id]);
      return <pre style={{ fontFamily: appearance.fontFamily }}>{text}</pre>;
    },
  });
  ```

- `experimental_composer` → `{}` — draw bb's composer input box everywhere
  bb shows a composer (a thread's composer, the New thread screen, queued and
  sent message editors): the editor, @-mention and slash-command menus,
  attachments, voice, the `+` and send menus and the send and stop controls.
  Banners, approval cards and queued messages above the box stay bb's.
  Registration: `{ id, title, description?, component }`. Exclusive (see
  exclusive-slots.md); the pick is `composer.provider`.
  While your composer is crashed, bb shows the bundled one with the same draft
  and attachments, and its toast offers Reload. With no composer plugin
  enabled, no composer is shown. bb's own composer is the bundled `plugins/composer`
  plugin, built on this slot; copy it to make your own.

  Read and write the draft with `useComposer()` (`draft`, `replace`) and
  submit with `useComposer().submit()`: inside the component they are bound
  to this box, and submit runs the box's own Enter action, which can steer a
  running thread. `submit({ experimental_mode })` picks queue or steer
  explicitly.

  `experimental_useComposerRenderer()` returns `input` (`surface`,
  `submission`, `mentionTriggers`, `commandTriggers`, `resolveMentionLink`,
  `attachments`, `history`, `voice`, sizing and
  collapse state, bb's `executionControls` and `compactBeforeSend`
  controls to place as you like, and `destination`, which you must render
  whenever it is set: it says where Enter sends, such as a handoff or a
  Reply to several threads, and carries its own controls),
  `inputLocked`, `focusComposerShortcut`, `decorationSources` (bb's and
  other plugins' highlight rules, in paint order), and host services
  (`threadLinks.parse`/`cached`/`resolve`, `clipboard.readMessage`/
  `readMessageImage`, `attachmentSrc`, `dispatchAppCommandKey`,
  `showError`). `input.submission.enter` and `.modifier` are the box's
  actions: `kind` (`send`, `queue` or `steer`), `requiresInput`,
  `shortcut`, and `run()`; gate each on `requiresInput` and your own
  upload and voice state. `input.compact` (`when: "always" | "narrow"`,
  `placeholder`) says when to show a one-line form; report the form you
  show in `editor.state.layout`, the only state a box reports; bb fills
  `useComposer().isRunning`, `isSubmitting` and `isSubmittingBlocked` from
  `submission`, `attachments` and `voice`. Pass your menu element and open state to
  `experimental_ComposerRoot` (`menuRef`, `menuOpen`). Mentions, attachments and history entries
  use the same `ComposerMention`, `ComposerAttachment` and
  `ComposerDraftSnapshot` shapes as `useComposer()`, and
  `input.resolveMentionLink(mention)` says what clicking any pill or
  attachment does. Search with `experimental_useComposerMentionSearch()`
  and `experimental_useComposerCommandSearch()`: call `search(query)` from the
  event that opens, changes or closes (`null`) the menu, next to your own
  state update, and the ranked `groups` for that query arrive in the same
  render. Each mention suggestion carries the `mention` to insert, its `text`
  and per-kind display fields. A command suggestion with `submitOnSelect`
  (bb's own `/clear`, `/compact` and `/handoff`) sends when picked; insert
  every other command so the user can add input. Call `dispatchAppCommandKey(event)` from the editor's key
  handler before handling a key, so bb's shortcuts work inside an editor that
  swallows keys. Pills look and copy like bb's own with
  `experimental_describePromptMention(mention)` (classes, tooltip, text) and
  `experimental_promptMentionClipboardAttributes(mention, text)`;
  `experimental_readPromptMentionClipboard(element)` reads a pill copied from
  any bb composer or message back on paste.

  Render `experimental_ComposerRoot` inside the composer's root element with
  `rootRef` and an `editor` (state, caret insertion, focus, thread drops,
  other plugins' popups and, optionally, voice transcript delivery). bb
  reaches the composer only through this editor. It publishes the editor to other plugins'
  `useComposer()`, runs bb's and other plugins' composer commands for keys
  inside the root, and makes the root the target of pane focus and of
  threads dragged from the sidebar. `experimental_useComposerContributions()`
  returns other plugins' `popups`, `plusMenuItems` and `sendMenuItems` with
  their host renderers (`Popup`, `MenuEntry`) and an `Actions` component for
  their inline actions; surfaces that hide plugin customizations return none.
  Other host components: `experimental_VoiceInputButton`,
  `experimental_VoiceRecordingBar`, `experimental_FailedVoiceRecordings`,
  `experimental_ShortcutHint`, `experimental_ImageLightbox`,
  `experimental_PromptMentionIcon`, `experimental_PluginIcon`,
  `experimental_ThreadTitleText` (`inline` flows the title inside a sentence),
  plus `experimental_useThreadTitleDisplayText`. `experimental_threadDisplayTitle(thread)`
  (pure, also on the root `@get-bb/plugin-sdk` entry) gives the title to pass
  them: `title`, else `titleFallback`, else `Thread <id prefix>`.

  ```tsx
  app.slots.experimental_composer({
    id: "plain",
    title: "Plain composer",
    component: () => {
      const composer = useComposer();
      const { input } = experimental_useComposerRenderer();
      return (
        <textarea
          value={composer.draft.text}
          placeholder={input.placeholder}
          onChange={(event) =>
            composer.replace({ text: event.target.value, mentions: [] })
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            void composer.submit();
          }}
        />
      );
    },
  });
  ```

  Experimental: see `docs/api_to_audit.md`.

- `messageDirective` → `{ attributes, source, message,
  openWorkspaceFile }` — register a leaf
  assistant-message directive. Registration:
  `{ id, component }` where `id` is lowercase kebab-case beginning with a
  letter (e.g. `inline-vis` matches `::inline-vis{file="demo.html"}`).
  Props: `attributes` is a `Readonly<Record<string, string>>` of untrusted
  parsed key/values (validate your own fields); `source` is the original
  directive text (useful for diagnostics); `message` is
  `{ id, threadId, turnId, projectId }` for the enclosing assistant (or
  nested agent) message. `openWorkspaceFile` is either
  `(path: string) => boolean` or `null`; pass it a worktree-relative path to
  open that file in the host's file viewer. It is `null` when the message
  surface has no file viewer, and it returns whether the host accepted
  the path. To open one of the same plugin's side-panel tabs, call
  `experimental_useAppPanel().openTab({ tab, params?, title? })`
  ([Panel controller](frontend-hooks-and-ui.md#panel-controller)); use normal
  plugin navigation as the fallback when it returns false.
  **Host behavior / fallbacks:** only assistant and
  nested agent Markdown activate directives — user messages, file previews,
  and other Markdown surfaces stay plain. Directives inside inline code or
  fenced code blocks stay literal. Incomplete streaming directives stay
  literal until the closing syntax arrives. Unknown, disabled, malformed, or
  crashing directives fall back to rendering the original `source` (the
  component ErrorBoundary still isolates a throw). A name several plugins
  claim shows a plugin picker with its `source` until the user picks one,
  which sets `messageDirective.byName` (see
  exclusive-slots.md). Treat
  attributes as attacker-controlled even though the model emitted them;
  load file data through `bb.sdk.files` with root/host confinement
  rather than trusting paths. Reference implementation:
  `plugins/inline-vis` (a folder or thread-storage HTML file shown in a
  borderless, sandboxed frame that follows the page's height and bb's theme,
  including relative assets and normal web loading).
- `experimental_codeFenceRenderer` → `{ code, language, status, index,
  message, Original }` — render fenced code blocks of chosen languages in
  assistant-message Markdown with a plugin component (e.g. a ` ```ui `
  block rendered live as the reply streams). Registration:
  `{ id, languages, component }`; `id` uses letters, digits, `-`, `_` and is
  unique within the plugin; `languages` is non-empty and each entry matches
  `/^[a-z0-9][a-z0-9+#._-]*$/`. A plugin may claim a language once across its
  registrations (duplicates are rejected at load). Props: `code` is the fence
  body so far, without the delimiters; `status` is `"streaming"` while the
  closing fence has not arrived and the reply is still being written,
  `"closed"` once the closing fence is present (`code` is final), and
  `"unclosed"` when the reply ended without one (for example an interrupted
  reply); `index` is the zero-based ordinal among fences of the same language
  in the message (other languages don't shift it); `message` matches
  `messageDirective`'s; `Original` renders BB's code block (highlighting,
  copy button, mermaid diagrams). BB mounts the component once per fence and
  keeps that instance while the message stays on screen, so component state
  survives the whole stream, including the fence closing and the reply
  finishing. State that must outlive the mounted component (a reload, the
  message scrolling out of the rendered window) belongs under
  `${message.id}#${language}#${index}`. `experimental_useAppPanel()`
  works inside it as for `messageDirective`. **Host behavior / fallbacks:**
  activates only where `messageDirective` does (assistant and nested agent
  Markdown); user messages, file previews, and plugin Markdown keep BB's code
  block. A language several plugins claim follows the exclusive-slot rule
  (`codeFence.byLanguage`; see exclusive-slots.md).
  BB's code block renders when the user picks it, when the plugin is missing
  or disabled, and for a fence whose component throws. While plugins load
  after a reload, a language a plugin drew last time keeps the size the fence
  last drew at that column width, showing a skeleton, so the reply doesn't
  move when the component mounts. After 3 s without your plugin, BB's code
  block renders with a note that BB is waiting for your plugin (or that it
  didn't load), and your component replaces it when it registers. Mount at your final
  size for the same reason: a component that draws in stages (a frame that
  waits for its page to report a height) should remember its last size and
  start there, as `plugins/inline-vis` does. A throw
  affects that fence only, and BB tries the component again when the fence's
  `code` or `status` changes, so a renderer that fails on a half-streamed
  body recovers on the next chunk. Treat `code` as attacker-controlled even
  though the model emitted it: run generated markup or scripts in a sandboxed
  frame, never in the bb page. Reference implementation:
  `plugins/inline-vis` (a ` ```inline-vis ` block holding an HTML page).
- Wide blocks: in either slot, wrap a block in `experimental_WideBlock`
  (`{ fit, className?, children }`) to let it grow past the text column the
  way bb's tables do, up to 1100px and the room the timeline leaves.
  `fit: "fill"` takes the full width (frames, charts); `fit: "content"` sizes
  to the child. Where bb keeps blocks in the column (user messages,
  reasoning) the child stays at column width with horizontal scroll.
  `plugins/inline-vis` wraps its HTML frames in it.
  Experimental: see `docs/api_to_audit.md`.
- `experimental_messageMetadata` → React metadata beside realized user and assistant
  messages in the main timeline and embedded `ThreadChat`. Registration:
  `{ id, placement?: "above" | "actionRow", component }`; omitted placement
  means above. `"actionRow"` renders in the message's action row, shows and hides
  with the actions, and never narrows them; components decide their own device
  policy (bb's own inline time hides itself on touch);
  bb's own inline message time uses it. The component receives `{ message }` with
  stable `id`, `threadId`, `createdAt`, `turnId`, and `role`; user messages also
  have `initiator`. Filter by returning null. Contributions retain bb, then
  plugin/registration order within each placement; each throw is contained
  independently. Text streaming does not update this context, and windowed-out
  rows unmount the component. See the Plugin Guide message metadata card for the
  public contract and examples.
- `messageAction` → an action on chat messages, in bb's thread view and in
  embedded `ThreadChat`. bb's own Copy, Edit, Copy link, Add to chat and Fork
  are registrations of this shape. Host-rendered chrome, no plugin component.
  It follows `experimental_threadAction`'s model — registration: `{ id,
  title, icon?, experimental_surfaces?, experimental_placement?,
  experimental_group?, experimental_order?, experimental_useData?, experimental_item?,
  experimental_selectionItem? }`. `experimental_useData({ threadId })` is a
  React hook bb calls once per timeline on screen, with that timeline's
  thread, while the timeline is mounted. Read the thread
  (`experimental_useThread(threadId)`) and plugin state there and return
  only what `item` needs: every message's actions are derived again when any
  `useData` value changes. bb's Fork returns one boolean: whether the thread
  has an environment, is not archived and its provider supports forking. `experimental_item(input)` is pure
  and synchronous, called per message while rendering: return null to leave
  the message without the action, or `{ label, icon?, disabled?, run }`,
  closing over what `run` needs. `experimental_selectionItem(input)` does the
  same for text selected in an assistant message; its input adds
  `selection: { text, markdown }` (`markdown` is the selection's Markdown
  source, which bb's Add to chat quotes). The item input is the
  [callback context](frontend-hooks-and-ui.md#callback-context) plus
  `{ message, composer, requestEdit, data }`; `message.threadId` is the
  timeline's thread.
  `experimental_placement` puts the item `"inline"` (default; an icon button
  that overflows into the "…" menu) or in the `"menu"` only.
  `experimental_surfaces` limits it to `"thread-view"` and/or
  `"embedded-chat"`. Every list sorts by `experimental_group` (unset sorts
  after every group), then `experimental_order` within it (ascending; unset
  last), then registration order with bb's own first, as thread actions do;
  groups draw no separator. Join one of bb's groups with
  `experimental_MESSAGE_ACTION_GROUPS` (`copy`: Copy link 10, Copy 20;
  `edit`: Edit 10; `compose`: Add to chat 10; `branch`: Fork 10). Inline
  actions that do not fit join the overflow menu as one block where the row's
  first inline action sorts. `run({ invokedFrom, confirm })` gets `"button"`,
  `"menu"` or `"selection"`; call `confirm()` to show a check mark on an
  inline button (it does nothing from a menu).
  `message` is a narrow stable reference `{ id, threadId, role, text,
  sourceSeqEnd, experimental_messageSeq, experimental_settled,
  experimental_attachments, experimental_imageUrls }` (never an internal
  timeline row): `experimental_messageSeq` is the sequence `?msg=`,
  `sdk.threads.message` and `bb thread log --message` use, `sourceSeqEnd`
  anchors provider-history forks, and `experimental_settled` is false while
  the message streams or its request is pending. `requestEdit` opens bb's
  inline sent-message editor, null when bb would not offer Edit there. bb's
  Fork is `sdk.threads.fork({ sourceThreadId: message.threadId,
  sourceSeqEnd: message.sourceSeqEnd, origin: "app" })` then
  `navigate.toThread(fork.id)`, offered on assistant messages when
  `composer` is set and its `useData` value is true. `composer` is
  the message's thread composer on this surface (or the inline editor of one
  of its queued messages while open), else null; bb's Add to chat is
  `composer.replace((d) => experimental_appendQuoteToDraft(d, text,
  attachments))` then `composer.focus()`. `experimental_appendQuoteToDraft(draft,
  text, attachments?)` (from `@get-bb/plugin-sdk/app`) is pure: it returns the
  draft with `text` appended as a `> ` blockquote on its own lines and each
  attachment the draft lacks (by path) added. A throw from `useData`, `item` or
  `selectionItem` drops the registration and is logged; errors from `run`
  (sync or async) are contained and logged, never breaking the timeline.
  The original form `{ id, title, icon?, experimental_surfaces?, run }` still
  works: an inline button on every user and assistant message and a
  selection-menu button, with `run({ threadId, message, selectedText?,
  composer })` plus the callback context.
- `app.commands.register` → a row in bb's quick palette (Mod+Shift+P), listed
  under "Plugins" beside bb's own commands. Host-rendered chrome, no plugin
  component — registration: `{ id, title, defaultShortcut?, experimental_keyScope?, isAvailable?, run }`. Both callbacks
  receive `{ threadId, projectId }` plus the
  [callback context](frontend-hooks-and-ui.md#callback-context), where
  `threadId` and `projectId` are null on surfaces without one, and
  `navigate` and `panel` act on the focused surface. `isAvailable` is called for palette listing and keyboard invocation — keep
  it cheap and synchronous — and hides the row when it returns false; a row
  that needs a thread should use it, because the palette opens anywhere and
  `panel` declines (returning false) when the focused surface has
  no such tab.
  Errors from either callback are contained and logged, never breaking the
  palette. Write self-identifying titles ("Linear: open issue for this
  thread"): the palette matches the query against the title.
  `app.slots.commandPaletteAction` is a deprecated alias accepting the same
  fields. Both entry points share one ID namespace; registering the same ID
  through either path twice rejects plugin setup.
  `defaultShortcut: { key: "i", mod: true, shift: true }` supplies an initial
  binding. `mod` means Command on macOS and Control elsewhere; omitted `meta`,
  `control`, `alt`, `shift`, and `mod` are false. Use a Command/Control/Alt
  chord or function key. Every command appears in Settings → Keyboard, even
  without a default. Colliding plugin defaults remain unbound with an
  explanation; assigning an occupied shortcut offers Replace binding or
  Cancel. User overrides survive plugin reload, disable, and re-enable under
  `plugin:<plugin-id>/<command-id>`. Keyboard invocation uses the same current
  context and error handling as the palette and is suppressed while a modal
  is open. Shortcuts run only while the plugin frontend is active.
  `experimental_keyScope: "pluginPage"` limits the binding to while one of
  the plugin's own nav panel pages is the focused surface (the focused pane in
  a split), and never while focus is in a field, an editor or a menu, or a
  modal is open. Another plugin's page-scoped binding on the same key does not
  collide with it; app-wide bindings and the plugin's own page commands do.
  Only this scope accepts a bare-key default such as `{ key: "c" }`, and only
  its commands can be rebound to bare keys; registering a bare default without
  it rejects plugin setup. The palette still lists the command wherever
  `isAvailable` allows, so a page command's `run` should work from other pages
  too (Tasks' `new-task` opens the Tasks page first).
  Show a command's current shortcut on the plugin's own buttons with
  `experimental_useCommandShortcut(id)`, which returns
  `{ label, ariaKeyshortcuts }` for the user's binding on this platform, or
  null while the command is unbound; never hardcode a label such as "⌥⌘R".
  In `renderSlot`, pass `experimental_commandShortcuts` (presentations by
  command id) to set what it returns.
  A focused terminal keeps unmodified keys and plain Control+letter for the
  shell, so prefer a chord with Command, Alt or Shift, or a function key,
  when the command should also run from a terminal.
  Registered shortcuts match by physical key when the active layout types a
  non-Latin character (Cyrillic, Greek, Hebrew, Arabic), and by the typed
  character on Latin layouts such as Dvorak. A plugin that handles keys
  itself compares them the same way with
  `experimental_matchesShortcutKey(event, key)` and checks modifiers itself.
  A command that acts on the composer the user is typing in registers through
  `app.composer.experimental_registerCommand` instead; see the composer
  section of frontend-hooks-and-ui.
- `experimental_timelineRenderer` → the expanded body of the timeline rows a
  provider plugin owns. Registration: `{ kind, component }`, where `kind` is
  one of the plugin's own extension item kinds (`"<pluginId>/<name>"`, as
  declared in `bb.providers.register({ extensionKinds })`) or
  `"tool"` for the generic tool items of the providers this plugin
  registered. A `"tool"` registration with `ownsTool: (toolName) => boolean`
  renders the rows of the plugin's own agent tools (`bb.agents.registerTool`
  or a tool source) in any provider's thread instead: bb asks it with the
  tool's own name (a `"bb:"` server prefix removed) for each tool row from
  bb's tools, the first plugin by id that answers true renders the row, and
  that wins over the provider's `"tool"` renderer. Answer true only for your
  own tools. Core kinds (messages, commands, file changes, reads, searches,
  delegations, plan steps) always use bb's renderers and are customized only
  through the bridge's presentation. The component receives `row` (id,
  threadId, turnId, kind, toolName, callId, status, startedAt, completedAt;
  for a call to one of the plugin's agent tools `callId` is the one its
  `execute` received in `ctx.callId`),
  `payload` (the extension item's validated payload, or `{ arguments,
  output }` for a tool call), `presentation` (the bridge's label, icon,
  title, detail, suppress and tint for the row, or null for a row without
  one), `thread` (`{ id, providerId }`) and `Original`, the host's
  declarative base for the body — render `<Original />` to keep it beside
  your own content. The row header (label, glyph, tint, headline) stays
  host-rendered. With no renderer registered,
  the declarative base renders, so a row never goes blank; a crash in the
  component is contained to that row.
- `experimental_providerIcon` → the React component bb draws as one agent, machine,
  or environment provider's icon. Registration:
  `{ providerKind, providerId, icon }`, with required `providerKind` (`"agent"`, `"machine"`, or `"environment"`); `providerId` is the provider's id (`"codex"`,
  `"git-worktree"`) — not the plugin id — and
  `icon` is a component receiving only `className` (host sizing plus the
  provider color class). Provider logo assets render as a `currentColor`
  mask; use an inline component when the mark needs custom theme-aware or
  multicolor rendering.
  A component beats the file logo for that provider; disabling the plugin
  falls back to it, and so does every surface shown before the plugin's
  deferred `app.tsx` has loaded. One registration per provider kind and id
  per plugin; if two plugins claim one provider kind and id the host keeps
  the first by plugin id and warns. providers.md shows an example; the
  `experimental_ProviderIcon` resolution order is in frontend-components.md.

## Active composer

`context.composer` (every [callback context](frontend-hooks-and-ui.md#callback-context))
is the composer the callback acts on: the handling composer for composer commands and
`plusMenu`/`sendMenu` rows, the message thread's composer for `messageAction`, and the
focused surface's active composer, or null, for everything else.
`experimental_useActiveComposer()` returns that active composer to app-wide components
such as overlays and plugin pages; inside a composer slot use `useComposer()`.

The active composer is the one holding the caret, or the one that held it before focus
moved into the command palette, a dialog, a popover or an overlay; otherwise the focused
surface's main composer; otherwise null (a plugin page without a composer). The handle is
detached like a `useComposers()` handle and names the same composer by `key`; the hook
re-renders when the active composer or its draft changes. Experimental: see
`docs/api_to_audit.md`.

```ts
app.commands.register({
  id: "insert-date",
  title: "Insert today's date",
  run: ({ composer }) => composer?.insert(new Date().toDateString()),
});
```
