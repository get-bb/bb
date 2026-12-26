# Showing a file

Write the file first, then emit the directive as its own block, in one piece:

```text
::inline-vis{file="demo.html"}
::inline-vis{file="notes.md"}
::inline-vis{source="thread-storage" file="reports/result.html"}
```

- `source` is `workspace` (the thread's folder, the default) or `thread-storage`
  (`$BB_THREAD_STORAGE`). Prefer thread storage for reports that shouldn't
  change the folder.
- `file` is relative to that source, never absolute. `.html`, `.htm`, `.md`, and
  `.markdown` work, up to 5 MiB.
- `height` is optional, from 80 to 2000 pixels. For HTML it caps the frame,
  which then scrolls; leave it out to fit the page. For Markdown it is the
  height of the preview, 256 by default.
- Don't put the directive in backticks or a code fence, or inside an
  `inline-vis` block. It would stay plain text.

HTML appears in the reply with a button that opens it in the sidebar. Markdown
appears in a card with its file name, a copy button, and "Show more" for long
documents. A wrong path shows an error in place.

## Assets next to the file

Relative images, scripts, and stylesheets load from the same source.

Through bb connect they load only when the `inlineVisEmbedAssets` experiment is
on (it is for early adopters). bb then embeds images, video, audio,
`<script src>`, and stylesheets with their `url()` and `@import` references, up
to 16 MiB in all. Files the page fetches at runtime (`fetch`, dynamic
`import()`) are never embedded and don't load remotely, so put that data in the
page.
