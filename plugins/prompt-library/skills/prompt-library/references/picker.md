# The Prompts picker

Open it with **+ → Prompts…** or **Ctrl+R** in a composer. The shortcut ("Search
prompts") can be changed in Keyboard settings.

## Use it

- **Thread**, **Project**, and **All** set the scope; the new-thread composer
  has the last two. The choice is remembered per kind of composer on this
  device.
- Arrow keys select, Tab switches scope, Enter inserts, and Escape closes.
  Desktop shows a preview beside the list. On a narrow screen, tapping a row
  opens it, with Back and Insert.
- The star, or Cmd/Ctrl+S, stars or unstars the selected prompt. **Star current
  draft** saves the draft.
- **Add title** in the preview footer names a starred prompt. Click a title to
  rename it, or save it empty to clear it.
- Inserting never sends. An empty composer gets the whole prompt, with
  attachments from history. Otherwise the text and mentions go in at the cursor.

## Search and ranking

Every query word must match one word of the prompt, ignoring case: exactly, as
its start, with one typo (in words of four or more letters), inside it, or as an
abbreviation that begins at its first letter (`tmln` finds `timeline`).

With a query there is one list: exact title matches, then prompts that start
with the query, then by kind of match in the order above. Ties favor starred
prompts, prompts of this composer's kind, and relevance (rare words, repeated
words, and short prompts score higher), which halves every seven days. A starred
prompt's age counts from its last use, and it appears once.

Without a query, starred prompts come first, by last use, then recent ones.

## Loading

The server loads history when the plugin starts, the newest 100 first and older
pages in the background. The picker shows what it has at once, and says
"Searching older prompts…" until it is complete. If loading fails, what is there
stays usable, and Retry continues.
