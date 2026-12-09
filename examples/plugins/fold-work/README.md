# Fold work example

This frontend-only plugin folds every run of two or more work rows between
messages (commands, file changes, reasoning, bb's own "Ran 3 commands"
summaries, finished turns) under one collapsed "Worked through N steps" row,
so a thread reads as its conversation. Open the row to see bb's own rows.

It registers one `app.slots.experimental_timelineTransform`. The transform
only reorders references to the rows it is given: bb draws the group header
and the rows inside it, and keeps messages in the reading order. Each group's
`id` is its first row's id, so a group stays open while the thread streams.

Install it from this directory and use `bb plugin dev` to see reloads:

```
bb plugin install ./examples/plugins/fold-work
```
