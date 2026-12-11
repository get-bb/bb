# Host frontend components

Host components:

- `ThreadChat` — bb's complete chat surface for an existing thread, rendered
  wherever plugin React runs (nav panels, thread-panel tabs, homepage and
  settings sections). This is the deliberate exception to the
  no-host-components rule: a stable product capability, not a UI kit. Props:
  `{ threadId, variant?, layout?, focusRequest?, permissionPolicy?,
  className?, leadingContent?, experimental_messageActions? }` —
  `variant` is `"full"` (standard chat controls, default), `"compact"`
  (side-panel presentation), or `"timeline"` (transcript without a
  composer); `layout` is `"contained"` (fills and scrolls within the
  parent, default) or `"document"` (grows with page content);
  `focusRequest` is a change-detected nonce that focuses the composer;
  `permissionPolicy` is `"inherit"` (default — sends run with the thread's
  own resolved permission mode and the picker renders as a dimmed label, so
  a plugin surface can never widen permissions) or `"editable"` (the
  instance gets a live picker, letting the user set a mode for this thread
  independently of the one it was forked from);
  `leadingContent` is a `ReactNode` rendered above the conversation,
  scrolling with it; `experimental_messageActions` takes `messageAction`
  registrations in the item form for this instance only, without
  `experimental_surfaces` or `experimental_useData` (read the component's own
  state instead), validated and ordered like the slot's and run with the
  rendering plugin's context. It replaces the retired `messageActions`
  prop: turn each old `{ id, title, icon?, roles?, run(message) }` entry into
  `{ id, title, icon?, experimental_item: ({ message }) => roles includes
  message.role ? { label: title, run: () => run(message) } : null }`. The host owns timeline loading, streaming, drafts, send/queue/steer/stop,
  attachments, execution controls, pending interactions, and read tracking —
  do not proxy thread data through your own RPC or rebuild the composer.
- `experimental_ProviderModelPicker` — bb's controlled provider, model, and
  reasoning picker. Props:
  `{ value: { providerId, model, reasoningLevel, serviceTier?, sessionOptions? }, onChange,
  routing?, allowProviderChange?, align?, disabled?, mixed?, showSessionOptions?, className? }`, where `routing` is
  `{ kind: "host", hostId }`, `{ kind: "environment", environmentId }`, or
  `{ kind: "project", projectId }`.
  It uses the same live catalog, defaults, capability
  reconciliation, retired-model handling, search, and provider branding as
  bb's composers. Provider switches wait for the target provider's verified
  catalog, then emit one coherent value with its default model and resolved
  reasoning without closing the picker; `serviceTier` is retained only when
  that provider supports it. Tier ids are provider-defined strings
  (`"default"`, `"fast"`, Codex `"ultrafast"`); the picker offers the tiers
  the selected model reports and emits `"default"` when the value names a tier
  that model does not offer.
  Set `showSessionOptions` to also show the selected model's picker-placed
  agent options, such as Codex's Daybreak toggle. Emitted values then carry
  their effective values on `sessionOptions` keyed by option id whenever the
  provider declares any (omitted when it declares none), and a provider switch
  resets them to that provider's defaults. Leave `showSessionOptions` off
  (default) when the caller does not persist `sessionOptions`.
  Failed or empty catalogs leave `value` unchanged. Alias it on import for JSX:

  ```tsx
  import { experimental_ProviderModelPicker as ProviderModelPicker } from "@get-bb/plugin-sdk/app";

  const [selection, setSelection] = useState({
    providerId: "codex",
    model: "gpt-5.5",
    reasoningLevel: "high" as const,
    serviceTier: "default" as const,
  });

  <ProviderModelPicker value={selection} onChange={setSelection} />;
  ```

  `allowProviderChange={false}` hides the provider tabs while leaving model,
  reasoning, and service-tier controls available for the fixed `providerId`.
  This is independent of routing: one environment can run several providers.
  `align` optionally sets the popover to `"start"`, `"center"`, or `"end"`;
  it defaults to `"start"`. `mixed` shows "Mixed" for a picker standing for
  several threads whose settings differ: no model is checked, reasoning and
  speed stay hidden, and nothing is reported until the user picks a model.
  Clear it when `onChange` reports that pick.

  Omit `routing` for server-machine discovery. Route by host for a selected
  machine, by environment when the catalog depends on an existing environment,
  or by project for the machine new threads in that project default to (the
  server machine when it has a checkout of the project, otherwise one that
  does).
  This is intended for settings and other compact forms that need an execution
  preference without a composer; do not fetch and reconcile provider catalogs
  again in plugin RPC. The built-in Tasks presets and Automations editor are
  reference consumers: both persist the coherent value and use it at spawn.
  Experimental: see `docs/api_to_audit.md`.

- `experimental_PermissionModePicker` — bb's controlled permission-mode
  picker. Props:
  `{ providerId, value, onChange, routing?, align?, disabled?, className? }`.
  The host resolves the provider's supported modes and the routed machine's
  permission ceiling with the same policy as the composer; it emits a corrected
  mode when a provider or routing change makes `value` invalid. A provisional
  or failed lookup never changes `value`. `routing` has the same
  host/environment/project shape as `experimental_ProviderModelPicker`. `align` accepts `"start"`,
  `"center"`, or `"end"` and defaults to `"end"`:

  ```tsx
  import { experimental_PermissionModePicker as PermissionModePicker } from "@get-bb/plugin-sdk/app";

  <PermissionModePicker
    providerId={selection.providerId}
    value={permissionMode}
    onChange={setPermissionMode}
    routing={{ kind: "environment", environmentId }}
  />;
  ```

  Use it beside the provider/model picker in settings and compact execution
  forms. Do not pass a plugin-computed option list or reconstruct provider
  capabilities. Tasks presets and Automations are the reference consumers.
  Experimental: see `docs/api_to_audit.md`.

- `experimental_BranchPicker` — bb's controlled branch picker for a standard
  branch choice. Props:
  `{ hostId, projectId, value, onChange, label?, placeholder?, disabled? }`.
  The host searches and refreshes local and remote branches for the selected
  project source. Use it when the provider owns only a nullable branch name,
  as the Worktree provider does.
- `experimental_useBranches({ hostId, projectId, query? })` — returns
  `{ branches, remoteBranches, isLoading, refresh }` for the same project-source
  query as the host picker. `refresh()` performs a blocking fetch of `origin` (or
  the only remote when there is no `origin`) on the enrolled machine. Use this when the plugin owns the menu or selection model.
- `experimental_useCheckoutState({ hostId, projectId })` — returns
  `{ isGit, unborn, detached, dirty, currentBranch, operation }`. Combine it
  with `experimental_useBranches` for checkout-specific controls. The Project
  checkout provider is the reference consumer: it owns its Current, existing,
  and new-from-base modes and reports ready or blocked inputs through its slot.

- `experimental_SourceCode` — bb's source viewer. Props:
  `{ content, path, overflow?, highlightedLines?, className? }` — `path`
  drives language detection, `overflow` is `"scroll"` (default) or `"wrap"`,
  and `highlightedLines` is a 1-based inclusive `{ start, end }` (default
  null). bb owns syntax highlighting, gutters, and the live code theme.
- `experimental_FilePreview` — bb's side-panel preview of one live file:
  its header (path, Preview/Raw, open in browser, Open in editor, download,
  file menu with refresh) and its loading, empty, missing and error states.
  Props (`ExperimentalFilePreviewProps`): `{ target, renderPreview }` — `target` is an
  `ExperimentalLiveFileTarget`; `renderPreview({ content, url })` (an
  `ExperimentalFilePreviewFile`) draws the
  Preview body of an HTML, Markdown or CSV file instead of bb's, with `url`
  the absolute raw-file URL for sibling assets. Raw mode and other file types
  stay bb's. A malformed target renders nothing. Reference: the Inline
  visualizations `page` file opener (`plugins/inline-vis/app.tsx`).
- `experimental_Diff` — bb's diff viewer. Props:
  `{ patch, path, view?, overflow?, showLineNumbers?, experimental_fullFileContents?,
  className? }` —
  `patch` is a unified patch for exactly ONE file and `view` is `"unified"`
  (default) or `"split"`. bb normalizes the patch, so a GitHub REST patch or
  a bare `@@` hunk works without synthesizing a `diff --git` header
  yourself; unparseable content degrades to plain monospace text.
  `experimental_fullFileContents` is
  `{ old: { path, content }, new: { path, content } }`; when supplied and
  consistent with the patch, bb enables expand-context controls between
  hunks. The caller owns loading those complete UTF-8 sides and omits the prop
  while it has only the patch. Reference: `plugins/github/app.tsx`.

  Alias both on import — JSX reads a lowercase-initial name as an intrinsic
  element:

  ```tsx
  import { experimental_Diff as Diff } from "@get-bb/plugin-sdk/app";

  <Diff patch={file.patch} path={file.path} />;
  ```

  Highlighting uses the host's shared worker pool from React context. Thread
  panels and plugin nav panels have one; homepage and settings sections do
  not, so code there renders unhighlighted rather than broken.
  Experimental: see `docs/api_to_audit.md`.

  Prefer these to importing the host's `@pierre/diffs` yourself. It is now
  1.7, which no longer exports `codeToHtml`, `createTransformerWithState`,
  `ShikiStreamTokenizer`, `AttachedThemes`, `EMPTY_RENDER_RANGE`,
  `DIFFS_DEVELOPMENT_BUILD`, `ALTERNATE_FILE_NAMES_GIT` or
  `FILENAME_HEADER_REGEX_GIT`: a plugin built earlier gets `undefined` for
  them, and `bb plugin build` fails with "No matching export". Its
  `FileOptions` and `FileDiffOptions` take a second type parameter
  (`FileOptions<undefined, undefined>`); repin the type-only devDependency
  to the host's `~1.7.2` with `bb plugin types`.

- `experimental_InfoSection`, `experimental_DetailRow`, `experimental_InfoList`,
  `experimental_InfoListRow` — the thread Info tab's building blocks, the ones
  bb's own rows and sections use. `experimental_InfoSection` takes
  `{ label, count?, accessory?, trailing?, children }`; it collapses inside an
  `experimental_threadInfoSection` and folds in the card's style inside a
  thread context item's card section. `experimental_DetailRow` takes
  `{ label, icon?, align?, children }`, where `icon` is any name
  `experimental_Icon` accepts. `experimental_InfoList` takes
  `{ items, getKey, renderItem, limit? }`. `experimental_InfoListRow` takes
  `{ leading, leadingLabel?, name, title?, context?, trailing?, onSelect? }`.
  Usage is in frontend-registration.md. Experimental: see
  `docs/api_to_audit.md`.

- `experimental_searchPickerOptions({ options, query, getLabel, getAliases? })`
  — bb's own picker search: fuzzy matches on each option's label and aliases,
  best first, non-matches dropped, `options` unchanged for a blank query. Use
  it so a plugin picker ranks like bb's. Experimental: see
  `docs/api_to_audit.md`.

- `experimental_ThreadContextCardRow` — the thread context card's row, the one
  bb's own rows use: `{ icon?, leading?, label, trailing?, title?, disabled?,
  onClick?, action? }`. `icon` is any name `experimental_Icon` accepts and
  `leading` draws any node in its place (an app or site icon), `trailing`
  draws at the row's end (a count or `+4 −1`), `onClick` makes the label a
  button, and `action` is a second control, such as a `…` that opens a menu,
  shown in place of `trailing` while the row is hovered or focused (always on
  touch screens). Usage is in
  frontend-thread-context-card.md. Experimental: see
  `docs/api_to_audit.md`.

- `Markdown` — bb's chat-message markdown renderer (same typography,
  spacing, and code styling as timeline messages). Props:
  `{ content, className?, experimental_document?, experimental_message? }`.
  Without a document, links use the surrounding message context. To preview
  an installed skill, pass the skill directory and the selected file's absolute
  path. Only images within that directory resolve to host files; local links
  do not gain a file opener. Folder and thread-storage documents use a
  non-null thread id and keep their file links.

  ```tsx
  <Markdown
    content={content}
    experimental_document={{
      threadId: null,
      rootPath: skillDirectory,
      target: { kind: "host", hostId, path: selectedAbsolutePath },
    }}
  />
  ```

- `UrlLink` — a real anchor whose ordinary HTTP(S) activation
  follows the current client's in-app/external-browser preference. It keeps
  internal BB routes in SPA history, preserves modifier clicks, copying,
  accessibility, and explicit anchor props, and leaves unsupported schemes and
  explicit targets to browser behavior. A `_blank` or named target preserves
  supplied `rel` tokens but adds `noopener noreferrer` unless `rel` explicitly
  contains `opener`. Use `useBbNavigate().openUrl(url)` for
  buttons, menus, and effects; its boolean reports whether the current app
  accepted the intent, not whether a later OS launch completed.
- `experimental_FileLink` — a real anchor for an explicit live file target:
  `{ kind: "workspace", environmentId, path }`,
  `{ kind: "host", hostId, path }` (absolute), or
  `{ kind: "thread-storage", threadId, path }`. Ordinary activation opens the
  current surface's shared BB preview. Its lazy context menu offers the
  built-in preview, matching plugin `fileOpener`s, the preferred external
  target, available client apps, and copy actions. Valid targets expose an
  encoded, scheme-safe href; traversal paths, ill-formed Unicode, and other
  malformed runtime targets are inert in both the app and SDK test harness.
  A `workspace` target's optional `experimental_ref` (`"HEAD"` or a 4–40
  character commit SHA; anything else makes the target invalid) previews the
  file read-only at that Git revision, labelled with the ref; external opens
  ignore it and open the working copy.
  Optional `location` is a one-based line/column or line range. For buttons and
  effects use
  `useBbNavigate().experimental_openFilePreview({ target, location })` or
  `.experimental_openFileExternally({ target, location })`; the boolean means
  host acceptance, not completed I/O. `experimental_openFilePreview` also
  takes `opener`, the id of one of your `fileOpener` registrations, to show
  that file with it for this open; an unregistered id falls back to BB's
  preview.
  The `experimental_useCanOpenFileExternally(target)` hook is true when the
  target resolves on its host and this client has an external file target
  for it; it is false while loading and re-renders the component when it
  changes. Every identity is explicit—never invent
  an environment id or turn a project id into a `workspace` target. The testing
  harness records both calls in `navigateCalls` and gates them with the
  `openFilePreview` / `openFileExternally` behavior options; its
  `canOpenFileExternally` option answers the hook.
- `experimental_PanelTabIcon` — `{ tabKey }`; the icon bb's tab strip draws
  for an open side panel tab, from `experimental_usePanelTabs()`; see
  frontend-panel-tabs.md.
- `experimental_useAppPanel` — returns the current surface's
  `ExperimentalPanelController`; see
  [Panel controller](frontend-hooks-and-ui.md#panel-controller). Targeted
  fixed tabs use `experimental_useFixedTabTarget(tab)` to read current-session
  state and call `clear()` when returning to an untargeted state. The frontend
  harness records every call in `experimental_panelCalls`, gates them with the
  `experimental_panel` option, and seeds state with
  `experimental_fixedTabTarget`.
- `experimental_NewThreadComposer` — bb's complete compose surface for
  CREATING a thread (the create-side counterpart to `ThreadChat`): prompt
  editor with @-mentions and expand, `+` attachments,
  provider/model/reasoning picker, voice, submit, and the row beneath with
  the project selector, the environment picker, the selected environment
  provider's own inputs control, the reuse picker, and permission mode.
  Never hand-roll a textarea + "Start thread" button. Props:
  `{ onSubmit, defaultProjectId?, defaultProviderId?, defaultModel?,
  defaultReasoningLevel?, defaultServiceTier?, defaultPermissionMode?,
  defaultEnvironment?, initialPrompt?, placeholder?, layout?, focusRequest?,
  className?, draftKey? }` — the `default*` props are SEEDS, not controlled
  values: the user can change every one, and each takes precedence over the
  project's remembered defaults when provided. They are value-compared each
  render; changing any of them after mount re-seeds every selection
  (including ones the user touched), so switching between two saved records
  in one mounted composer reloads that record's values. `initialPrompt`
  seeds the draft only while it is still empty, as a string or as
  `ComposerInsertPart[]` (the same parts `useComposer().insert()` takes, so
  path, attachment, and your own mentions arrive as pills; parts `insert()`
  would reject leave the draft empty and log a warning); `layout` is `"contained"`
  (default) or `"document"` like `ThreadChat`; `focusRequest` is a
  change-detected nonce that focuses the editor; `draftKey` picks where the
  draft persists (default: a key scoped to your plugin). The project selector
  offers the same "New project" entry as bb's main new-thread view; the
  project it creates becomes this composer's selection without navigating
  away.

  This component has no plugin composer-host binding. Composer customizations
  and `useComposer()` writes do not reach this composer instance.

  The environment row is provider-driven. The picker lists structurally
  eligible environment providers under each machine. Projectless-only
  providers are absent from project pickers, and project-only providers are
  absent from projectless pickers. Availability is resolved for that
  project and machine: available rows work normally; setup-required rows show
  the plugin's message and submit routes to that plugin's settings; unavailable
  rows are disabled with the provider's message. Choosing a row chooses that
  provider and its machine; everything else that provider needs comes from
  its plugin's `experimental_environmentProviderInputs` control, rendered
  beside the picker (frontend-core-slots.md). The reuse
  picker beside it offers the environments this project's live threads are
  already running in. bb contributes no branch chip of its own: the worktree
  provider's control owns the base branch, and the checkout provider's owns
  the directory and the branch to switch to.

  An environment composition (backend-machines.md) appears once, outside
  existing-host groups; when its machine provider declares inputs, that
  provider's `experimental_machineProviderInputs` chip renders before the
  environment provider's inputs chip.

  Store-then-restore: the request's selection fields map to the `default*`
  seed props. The host composer creates `input` and `executionInputSources`
  from its draft and selection provenance. A plugin can re-open a saved
  selection with
  `defaultProviderId={saved.providerId}` / `defaultModel={saved.model}` /
  `defaultReasoningLevel={saved.reasoningLevel}` /
  `defaultServiceTier={saved.serviceTier}` /
  `defaultPermissionMode={saved.permissionMode}` /
  `defaultEnvironment={saved.environment}` (plus `defaultProjectId` and
  `initialPrompt`). An untouched submit reproduces equivalent supported
  selections. The host can reconcile a stale model, reasoning level, or
  service tier. Environment limits are: `project-default` seeds nothing; a
  missing host falls back; a `reuse` worktree needs an unarchived thread; an
  unmanaged path becomes null; and a managed default branch can resolve to a
  configured named base branch.

  Projectless threads: the project picker always offers "Don't work in a
  project". That choice submits BB's personal-project id in `projectId` (not
  `null`) and uses an eligible projectless environment provider. The provider
  supplies its own inputs and folder; the composer does not synthesize a
  `personal-workspace` request.
  Forward both fields unchanged to `threads.spawn`. If you need metadata for
  the selected project, call `bb.sdk.projects.list({ includePersonal: true })`
  because the ordinary list omits the personal project.

  The composer resolves selections; YOUR PLUGIN creates the thread. On
  submit it calls `onSubmit(request)` with a JSON-serializable
  `NewThreadRequest`
  `{ projectId, providerId, model, reasoningLevel, permissionMode,
  serviceTier?, sessionOptions?, executionInputSources, environment, input }`
  (`sessionOptions` only when the user changed an agent option the provider
  declares), plus `sendAt` for a scheduled send and `pluginSubmission` when a
  plugin row such as Drafts' "Save draft" submitted with `experimental_data`;
  keep both, or those rows turn into ordinary sends. Hand it to
  `useSdk().threads.spawn` from the frontend (or forward it verbatim to your
  backend rpc and `bb.sdk.threads.spawn` when the create needs server-side
  work), adding `sectionId` / `parentThreadId` / `title` / `visibility`
  yourself — both clients fill in `origin: "plugin"` and `originPluginId`, so
  threads created this way stay attributed to your plugin. The draft clears
  when `onSubmit` resolves and is KEPT if it throws, so a failed create never
  loses what the user typed.

  Alias it on import — JSX reads a lowercase-initial name as an intrinsic
  element, so `<experimental_NewThreadComposer />` does not compile:

  ```tsx
  // app.tsx
  import {
    experimental_NewThreadComposer as NewThreadComposer,
    useSdk,
  } from "@get-bb/plugin-sdk/app";

  const sdk = useSdk();
  <NewThreadComposer
    defaultProjectId={projectId}
    onSubmit={async (request) => {
      await sdk.threads.spawn({
        ...request,
        ...(sectionId ? { sectionId } : {}),
      });
    }}
  />;
  ```

  Experimental: the `experimental_` prefix will drop once the entry in
  `docs/api_to_audit.md` is audited. Give it real width — the control row
  does not fit in a ~420px column.

- `experimental_FollowUpComposer` — bb's composer box for a message to
  threads that already exist (SDK 0.6.227): mentions, slash commands,
  attachments, voice, prompt history and other plugins' composer
  customizations, which see the scope `{ kind: "threads", threadIds,
  projectId, environmentId }`. Props: `{ threadIds, projectId, environmentId,
  providerId, onSubmit, draftKey?, placeholder?, submitLabel?, destination?,
  executionControls?, steerable?, autoFocus? }`. `destination` renders inside
  the box above the editor (a recipients row); `executionControls` sits where
  bb puts its model picker. `onSubmit({ input, mode, sendAt?,
  pluginSubmission? })` gets fields `bb.sdk.threads.send` takes; send them to
  each thread yourself. `steerable` adds the steer action; Enter then queues
  or steers per the user's follow-up setting, as in a thread's composer. The
  box clears the draft on submit and restores it if `onSubmit` rejects. Bulk reply (`plugins/bulk-reply`) is the reference
  caller.
- `experimental_VoiceInputTextarea` — a controlled textarea with bb's voice
  input (the prompt box's microphone preference, transcription service, and
  errors). Props: `value`, `onValueChange(value)`, optional
  `onVoiceInputActiveChange(active)`, and any other textarea attribute,
  including `ref` and `className`, which reach the `<textarea>`. Style the
  textarea yourself; bb adds bottom padding and the microphone controls when
  voice input is supported and renders a plain textarea otherwise (also in
  `renderSlot`). Transcripts append to `value` and are never submitted. Hold
  submission while `onVoiceInputActiveChange` reports `true`. The registry's
  `voice-input-textarea` item re-exports it, and `question-form` uses it for
  free-text answers. Alias it on import like `experimental_NewThreadComposer`.

## Shared app and provider icons

Use `app.experimental_icons.register({ name, component })` during
`definePluginApp` setup to add or override a shared app icon. Names are trimmed
and must be nonempty; namespacing is recommended, not required. Any plugin can
render the name with `experimental_Icon`. Duplicate names within a plugin reject
setup. Across plugins, the first plugin id in lexical order wins and bb warns.
Registration returns `void`; reload replaces registrations and unload restores
the next owner or built-in. A rejected setup preserves the previous generation.

A registered name is a BB icon name everywhere one is accepted, not only in
`experimental_Icon`: every host icon field resolves a registration first, then
a built-in, then a manifest-declared `"<pluginId>/<name>"` glyph. Register for
a component, colour, or to override a built-in; declare in the manifest for
icons a server declaration must validate or that must work with no frontend
bundle.

`experimental_Icon` accepts `name`, optional `fallback` (default `Zap`),
`className`, `style`, `aria-label`, and `aria-hidden`. Registered artwork receives
`className` for sizing and inherits color. Missing names try the fallback, then
built-in `Zap`; throwing and recursive artwork is contained. Mounted icons update
when plugins load, reload or unload.

Machines have composite icon names, `machine:<kind>[:<os mark>]`, such as
`machine:laptop:apple` or `machine:server:ubuntu`: the machine's kind with its
operating system's brand mark cut into the corner. Pass one to
`experimental_Icon` like any other name. `experimental_machineIconName(host)`
builds it from a host's `kind` and `os` (as `useSdk().hosts` returns them);
`PluginSidebarThread.host.experimental_icon` and
`experimental_useEnvironment().environment.host.icon` carry it already.

`experimental_ProviderIcon` requires `providerKind` (`agent`, `machine`, or
`environment`) and the existing provider record as `provider`, plus optional `fallback` (default `Code`), `className`, `aria-label`,
and `aria-hidden`. It reads `id`, `logoUrl`, `icon` (agent `{ glyph }` or machine/environment
string), and `strings.iconTint` without fetching. An id-only record resolves a
frontend registration or fallback. For example:

```tsx
<ProviderIcon
  providerKind="agent"
  provider={provider}
  fallback="Bot"
  className="size-4"
/>
```

Resolution is the matching kind/id `app.slots.experimental_providerIcon` override,
then a legacy unscoped override, then
declared logo mask, then glyph through the shared app registry, then fallback.
Invalid tints are ignored. Overrides update and remount per plugin generation;
throwing or recursive overrides fall back to declared artwork. Without a label,
the mark is decorative. Provider Usage and Tasks use this shared renderer.

These APIs do not change manifest branding, declared SVG assets, or server-side
presentation validation. Plugin branding does not consult provider icon slots.
The Plugin Guide's Host components card documents the public contract and the
SDK declarations supply the exact types.
