# Fold work example

This frontend-only plugin replaces bb's folding of a thread's work. It takes
bb's own "Ran 3 commands" folds apart and folds all the work between two
messages (commands, file changes, reasoning, status lines, finished turns)
under one collapsed "Worked through N steps" row, so a thread reads as its
conversation. Open the row to see bb's own rows.

It registers one `app.slots.experimental_timelineTransform`. bb's folding is
a transform too and runs first, so this one receives bb's folds as groups
and unfolds them through `group.rows`. bb draws the group header and the rows
inside it, and keeps messages in the reading order. Each group's `id` comes
from the message before it, so an open group stays open as the run grows.

A `step` group (the default style) of a single work row does not fold: bb
draws that row with a quiet header, as it does for a step of one call.

Install it from this directory and use `bb plugin dev` to see reloads:

```
bb plugin install ./examples/plugins/fold-work
```
