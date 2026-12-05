# Astra: bb box in the look of BB

**Question.** Can the platform and its apps feel like the same BB people use today,
without replacing Astryx or teaching the shell about threads?

**Answer.** Yes. Most of the difference is geometry, not widgets. Remove the inset
sheet and its shadow. Put one seam between the app sidebar and the canvas; keep
the header, message column and composer on that canvas. A denser neutral theme
gets the existing Astryx lists, inputs and buttons close. In particular, dark
mode should not be a white sheet translated to three charcoal cards.

![Thread comparison: BB on the left, Astra on the right](comparisons/thread.jpg)

## Run it

From `bb-box/`, with Node 24 and pnpm 11.15.0:

```sh
pnpm install --frozen-lockfile
./spikes/bb-look-astra/run.sh --port 4517
```

Open `http://localhost:4517/?theme=light#thread`. Use the rail to switch apps
or open Settings. The moon/sun switches the entire mock; the initials open the
access preview. The footer on that form switches between sign-in and setup.
Each screen has a direct hash address (the filename before the theme below).
Without a theme parameter, the first render uses the browser preference.

This is local sample data, not a second implementation of the platform. Type
in the composer, expand the tool call, inspect versions, pick an archive or
preview an invitation. No message is sent, file uploaded, account created or
credential saved. The runner links the platform's installed dependencies into
this ignored `node_modules`. `run.sh build` produces a static `dist/`; from
this folder run `node_modules/.bin/tsc -p tsconfig.json` to check the spike.

## Screens

All Astra captures are 1280 × 800 in Chromium. Open a comparison at full size:
BB is on the left, Astra on the right; light above dark.

| Screen                   | Light                               | Dark                              | Compare with BB                          |
| ------------------------ | ----------------------------------- | --------------------------------- | ---------------------------------------- |
| Agents: conversation     | [Light](screens/thread-light.jpg)   | [Dark](screens/thread-dark.jpg)   | [Side by side](comparisons/thread.jpg)   |
| Agents: new thread       | [Light](screens/new-light.jpg)      | [Dark](screens/new-dark.jpg)      | [Side by side](comparisons/new.jpg)      |
| Machines                 | [Light](screens/machines-light.jpg) | [Dark](screens/machines-dark.jpg) | [Side by side](comparisons/machines.jpg) |
| Apps and installation    | [Light](screens/apps-light.jpg)     | [Dark](screens/apps-dark.jpg)     | [Side by side](comparisons/apps.jpg)     |
| Sign-in methods          | [Light](screens/settings-light.jpg) | [Dark](screens/settings-dark.jpg) | [Side by side](comparisons/settings.jpg) |
| Members                  | [Light](screens/members-light.jpg)  | [Dark](screens/members-dark.jpg)  | [Side by side](comparisons/members.jpg)  |
| Tokens                   | [Light](screens/tokens-light.jpg)   | [Dark](screens/tokens-dark.jpg)   | [Side by side](comparisons/tokens.jpg)   |
| MCP clients              | [Light](screens/clients-light.jpg)  | [Dark](screens/clients-dark.jpg)  | [Side by side](comparisons/clients.jpg)  |
| Sign in                  | [Light](screens/sign-in-light.jpg)  | [Dark](screens/sign-in-dark.jpg)  | [Side by side](comparisons/sign-in.jpg)  |
| Create the owner account | [Light](screens/setup-light.jpg)    | [Dark](screens/setup-dark.jpg)    | [Side by side](comparisons/setup.jpg)    |

**What the references are.** The BB client lives in `apps/app` in this checkout;
`apps/web` publishes its guides. The light Agents references are the published
[navigation rail](../../../apps/web/public/changelog/0.46.0/navigation-rail.jpg)
and [conversation](../../../apps/web/public/guides/claude-code-and-codex-together/window-talk.webp).
Dark uses the client's actual Ladle new-thread composer and paged-thread
scrollback stories, not recolored photos. Machine, general settings, marketplace
and access-list references are the BB `settings--settings--full-page` story
at `/settings/{machines,marketplaces,devices}` and `/settings`, in both themes.
Devices has two fixture browser records. For both account forms the comparator
is BB's actual `PairingScreen`, mounted separately with a query provider and BB
CSS. BB admits devices, not workspace email accounts: Devices and Pairing are
visual counterparts, not claims that the products share an identity flow.
Likewise a box installs archives, not plugins from a marketplace.

## What to carry into the product

Source of truth: [BB theme](../../../apps/app/src/components/ui/theme.css),
[PageShell](../../../apps/app/src/components/ui/page-shell.tsx),
`packages/shared-ui`, the thread-list and composer plugins. On the box side,
compare `packages/ui/src/{UiProvider,page,styles.css}`, the platform rail and
settings, Machines' Computers page and the carried web app's Sidebar, ChatView
and composer. The spike imports box UI and Astryx, **no BB React components**.
The small BB mark is the published brand SVG.

In Agents, **Threads** holds threads not filed in a named section. It is a
peer of **bb box** and **Field notes**, not their heading. All three use the
same row and collapse independently, following BB’s
[TopLevelSidebarSection](../../../plugins/thread-list/app/list/TopLevelSidebarSection.tsx).

| BB role               | Astryx mapping / Astra choice                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canvas, ink           | `--color-background-{body,surface,card,popover}` share BB's canvas. Canvas/ink OKLCH lightness: 1/.3211 light, .195/.81 dark, zero chroma. Ink drives primary text and icons.                     |
| Sidebar, seam, state  | Mix ink into canvas in OKLCH: sidebar 2.2%/4.3%, border 14%/19.4%. A slightly deeper rail and selected fill remain local navigation roles. Use neutral focus and outline, not a brand-color wash. |
| Quiet text and status | Secondary ink .44/.78; subtle .50/.68. Reserve green for an online/running dot; always print the state too.                                                                                       |
| Type                  | Keep Inter Variable. Chrome and Astryx body/label 13px, supporting 12px; messages 15px/22px, mono for paths and commands. Titles 18px semibold.                                                   |
| Space                 | 4px base rhythm; 8px list insets, 28px sidebar rows, 48px header. 52px rail + 268px sidebar in this desktop mock. Cap the reading area at 760px including padding, as BB does.                    |
| Shape                 | Astryx inner/element/container/chat radii 4/6/8/12px. Flat groups, 1px borders; only the composer gets a slight lift.                                                                             |

**Work split if chosen:**

1. **Shared theme.** Start in `@bb-box/ui`'s Neutral provider, as
   [astra.css](astra.css) does here. Put palette, font metrics, radius, focus,
   list padding, button elevation and field density in the Astryx theme.
   Keep Astryx Button, IconButton, Tooltip, TextInput, Avatar, List, Badge and
   MoreMenu as components, not reimplementations. Tune outlined secondary
   buttons against BB; don't apply a blanket radius to every element.
2. **Shell and page wrappers.** Replace Sheet's outer gap with flush panes.
   Add small shared header, sidebar-row and status-dot-with-label wrappers;
   retune Group/Row/ListRow and CopyLine. Shell owns app rail, account and
   active route. An app owns the adjacent sidebar in its own frame. Keep
   `init.theme` and live theme messages; do not reach into an iframe or store
   the choice there. Preserve phone navigation and focus order.
3. **Agents.** Retheme the carried web app's sidebar, grouped threads, Markdown,
   settled tool disclosure, composer toolbar and branch/machine context.
   Keep its editor, stream, tool renderer and keyboard behavior. The transcript
   is an app-specific layout, not a generic chat component in the shell.
4. **Machines and shell pages.** Use shared rows for own/shared computers,
   status and pairing. On Apps, show running state and version together; keep
   install, rollback and destructive confirmation separate. Apply the same
   groups to account methods, members, tokens and clients. Use the 384px access
   card for sign-in, invitation and owner setup; don't add a second wizard.
5. **Verify in real frames.** Compare the same fixture in both modes, check a
   narrow viewport and keyboard-only navigation, then run the existing frame,
   machine, package and platform suites. No protocol or storage change is
   part of this direction.
