---
name: inline-vis
description: "Shows an HTML chart, table, diagram, mockup, demo, or report, or a Markdown document, inline in the bb chat reply. Use when the user asks to see or visualize something, or when a picture or interactive page explains it better than text."
---

# Inline previews

| Form                               | Use it for                                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| ` ```inline-vis ` fenced block     | A small, self-contained HTML page written in the reply. Nothing is saved.                                                                     |
| `::inline-vis{file="…"}` directive | An HTML or Markdown file: bigger pages, pages with their own assets, anything to keep. Read [references/files.md](references/files.md) first. |

A bb harness thread has no folder or thread storage, so it can only use the
fenced block.

The page appears as part of your reply, with no card or title bar. Put it where
it belongs, and don't announce it or repeat what it says.

## Write a fenced block

````text
```inline-vis
<div style="display:flex;gap:12px">…</div>
```
````

- The body is an HTML fragment or a full document. The block takes no
  attributes.
- Close the fence. Until then the reader sees "Writing visualization…", and an
  unclosed or empty block shows as ordinary code.
- If the page contains three backticks, fence it with four.
- Inline the CSS, JavaScript, and data, or load them from absolute `https://`
  URLs. Relative paths don't work.
- Keep it small, since every character is part of your reply. Write a file for a
  large page.

## Lay it out

The frame has no border and sits on the thread's own background. Design for any
width from 360px to 1100px: about 710px on desktop, wider when the window has
room, and 360px on phones.

- Give `html`, `body`, and the outermost element no background, border, side
  padding, or banner title. This overrides a general style preference such as a
  black page.
- Use fluid widths. Give charts fixed pixel heights.
- Let the content set the height. `100vh` or `height: 100%` on `html` or `body`
  can make the frame grow again and again. The frame fits up to 2000px, then
  scrolls.
- If a box needs its own background, give it at least 16px of padding and
  `var(--radius)` corners.

## Use the theme

bb sets these CSS variables on `:root`, and they follow the user's theme and
light or dark mode live. Use them instead of fixed colors:

- **Surfaces and text**: `--background` (the thread around the frame),
  `--foreground`, `--muted`, `--muted-foreground`, `--subtle-foreground`,
  `--card`, `--card-foreground`, `--popover`, `--popover-foreground`,
  `--surface-raised`, `--surface-recessed`.
- **Controls**: `--primary` and `--primary-foreground` (solid buttons),
  `--secondary`, `--secondary-foreground`, `--accent` and `--accent-foreground`
  (hover), `--border`, `--input`, `--ring`.
- **Color**: `--brand` (the one accent), `--destructive`,
  `--destructive-foreground`, `--destructive-text`, `--warning`,
  `--warning-text`, `--success`, `--attention`, `--diff-added`,
  `--diff-removed`.
- **Chart series**: `--chart-1` to `--chart-6`.
- **Shape and type**: `--radius`, `--shadow-xs`, `--shadow-sm`, `--shadow-md`,
  `--shadow-lg`, `--font-sans`, `--font-mono`.

The page starts with bb's background, text color, and 14px sans font, no body
margin, and no visible scrollbar. Your CSS overrides it.

## What a page can do

- Scripts, forms, and remote images, fonts, fetches, and WebSockets work, within
  the usual browser rules (CORS, mixed content).
- The frame is sandboxed. It can't reach bb, cookies, or storage, open pop-ups,
  or download files.
- An outside link opens a new browser tab. An `#anchor` moves within the page.
