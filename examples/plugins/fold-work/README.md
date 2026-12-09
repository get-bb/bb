# Fold work example

This frontend-only plugin folds all the work between two messages (commands,
file changes, reasoning, bb's own "Ran 3 commands" summaries, finished turns)
under one collapsed "Worked through N steps" row, so a thread reads as its
conversation. Open the row to see bb's own rows.

It registers one `app.slots.experimental_timelineTransform`. The transform
only regroups the rows it is given: bb draws the group header and the rows
inside it, and keeps messages in the reading order. Each group's `id` comes
from the message before it, not from its first row, because bb re-bundles
work rows while a turn streams (one "Ran a command" row becomes "Ran 2
commands" with a new id). A stable `id` keeps an open group open.

Install it from this directory and use `bb plugin dev` to see reloads:

```
bb plugin install ./examples/plugins/fold-work
```
