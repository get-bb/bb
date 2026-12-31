---
name: browser-automation
description: "Drives headless browsers, BB Desktop, or the user's running, signed-in Chrome over CDP with their approval. Use to test web UIs, take screenshots, or work on sites that require sign-in."
---

# Browser automation

Open one session, keep its ID, then work in short scripts: inspect, act, verify,
close.

```sh
bb browser-automation open --backend local --headless --machine <host> --json
bb browser-automation run <session-id> --script 'const p = await browser.getPage("main"); await p.goto("https://example.com"); await p.snapshot()' --json
bb browser-automation run <session-id> --script 'const p = await browser.getPage("main"); await p.click("ref/e6"); await p.snapshot()' --json
bb browser-automation screenshot <session-id> --page main --json
bb browser-automation close <session-id>
```

## Choose the backend

- **Headless** (`--backend local --headless --machine <host>`): the default
  choice for testing. It has a clean profile and runs on the machine you name,
  so `localhost` means that machine.
- **Desktop** (`--backend desktop --machine <host> --desktop <instance-id>`):
  for work the user should watch or that needs their signed-in cookies. Find the
  instance with `bb browser instances --host <host> --json`. Add
  `--tab <tab-id>` only when the user asked you to use that open tab.
- **Running Chrome** (`--backend chrome --machine <host> --port <number>`):
  when the user explicitly asks to use their signed-in Chrome, open a new
  page in that profile without copying cookies or signing in again. Confirm
  the machine and the port shown in `chrome://inspect/#remote-debugging` with
  them first. Tell them when to click **Allow**. See
  [Chrome approval](references/sessions.md#chrome-approval) before opening.

When the user must act in a desktop tab, for example to sign in or approve
something, run `stop` first and then ask. That gives them the tab, and nothing
you do later closes it. When they are done, go on in the same tab with a new
`open` and `--tab <tabId>`, using the `tabId` that `open` and `stop` print.

Never switch machine or backend silently. If one is unavailable or its runtime
fails to install, report that as a setup problem. `--machine` takes an exact
host ID or an unambiguous name. Cloud browsers and arbitrary CDP endpoints are
unsupported.

A session belongs to the current thread, or to `--thread <id>` outside one.

## Show the user the preview

A headless `open` returns a `previewDirective`, such as
`::browser-preview{session="<session-id>"}`. Copy it into your next message
exactly once, on its own line, before you go on. Don't put it in backticks or a
code fence, and don't change the ID. It becomes a live view of the browser.
Desktop and approved Chrome sessions return none.

## Work in the page

- Take a fresh snapshot after every navigation or page change, and use only refs
  from that snapshot. Old refs, invented selectors, and agent-browser refs fail.
- After each action, check the URL, text, or snapshot. Take a screenshot only
  when the look matters.
- Scripts are trusted JavaScript with Puppeteer-style page APIs, not a sandbox.
- Inside a script, take a bounded capture with
  `await p.shot({type:"jpeg",maxEdge:960,quality:70}); undefined`.
- `screenshot` and `run` return image paths on the browser's machine. Open the
  path with your image-reading tool when you are on that machine. Never print
  base64 image data into the conversation.
- `--script-file` also needs `--script-host <host-id>`, the machine the file is
  on.

## Finish

Close every session you open. Read or copy captures first, because closing
deletes them. If `close` or `stop` fails, the browser may still be running: run
`close` again.

Read [references/sessions.md](references/sessions.md) when the browser is on
another machine and you need its screenshots, when a run fails or a session
expires, when a page opens new tabs, or before a script that runs longer than 30
seconds.
