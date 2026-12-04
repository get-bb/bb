Send one follow-up to several threads at once.

## What you get

- **Reply to N threads** in the sidebar's selection menu, while the **Reply to several threads** experiment is on (Settings → Experiments; on for early adopters).
- One composer for the whole selection, with mentions, slash commands, attachments and voice. A **To** row lists the recipients; expand it to see each thread's status or remove one.
- bb's model picker when every thread uses the same provider. It shows **Mixed** when their models, reasoning or speed differ; untouched, each thread keeps its own settings, and a picked model applies to all of them.
- `bb bulk-reply send` for the same send from the CLI.

## How it works

1. Shift-click threads in the sidebar to select them.
2. Right-click the selection and choose **Reply to N threads**.
3. Write the message and press Enter.

Each thread gets the message as an ordinary follow-up. When a recipient is working, Enter and ⌘ Enter queue or steer it the same way they do in a thread's own composer, following **Settings → General → Default thread followup behavior**. Drafts' **Save draft…** and **Send later…** work here too and apply to every thread.

If some threads fail, the composer stays open for only those threads with your message, and a toast says how many missed it. Closing the dialog keeps the draft for next time.

## CLI

```bash
bb bulk-reply send "Rebase on main and rerun the tests" --thread thr_a --thread thr_b
```

Threads are sent to in order. `--mode steer-if-active` steers into running turns, and `--json` prints each thread's delivery. The command stops at the first thread that fails and names the threads that already have the message.
