The sidebar thread list, as a plugin.

## What you get

- **Pinned** and **Threads** sections, plus the custom sections you create.
- Organize by project, by machine, or chronologically, with sort by updated, created, or title.
- Nested child threads, worktree grouping, drag to reorder, pin, nest, and move between sections.
- **Filter** by Active, Archived or both in any organization. Selecting both keeps archived children under active parents.
- **Customize list** can move the Archived button into More without changing the filter.
- A dedicated **Archived** view, grouped by archive date, newest first. Open it from the bottom of the sidebar and use the back arrow beside the **Archived** title to return. Parents start collapsed each time the archive opens and scroll with their children. Children appear only under an archived parent. Use Filter in the main list to find a child archived on its own.
- Inline rename, keyboard jump shortcuts, and the same status glyphs bb draws elsewhere.
- Agent provider icons before thread titles, controlled by Organize → Rows → Provider icons.
- A metadata line under thread titles where plugins show details such as the pull request number, controlled by Organize → Rows → Metadata.
- Unread threads listed above read ones, controlled by Organize → Groups → By read status.

## How it works

The plugin reads bb's live thread view through the plugin SDK and stores your layout choices (organization, sort, section order, collapsed groups) in its own storage, synced to every open window. Sections and thread moves go through bb's public API, so `bb thread section` and this list always agree.

Disable the plugin to hide the list; another thread-list plugin can take its place under Settings → Appearance.
