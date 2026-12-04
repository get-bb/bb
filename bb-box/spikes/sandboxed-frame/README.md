# Spike: an app frame isolated without its own hostname

**Question.** Can every app's frontend be served from the platform's one origin and one port, and
still be unable to touch the shell, the platform's cookie or another app? Subdomains per app give
that isolation but need wildcard DNS and a wildcard certificate as soon as you leave localhost,
which breaks "one command, then connect from your phone".

**How.** The platform sends `Content-Security-Policy: sandbox allow-scripts allow-forms` on an
app's HTML. The browser then gives that document an opaque origin wherever it is loaded, in a
frame or as a tab.

**Run it.** `node server.mjs`, open http://127.0.0.1:20891/ and read the JSON the frame prints.
Open http://127.0.0.1:20891/apps/hello/ for the same app as a tab.

**Answer (Chromium 2026-12-02; Firefox and Safari not tried).** It works.

| Check                                               | Result                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The app's origin                                    | `null` (opaque), in a frame and as a tab                                                                |
| `localStorage`, `document.cookie`                   | Both throw `SecurityError`: an app keeps nothing in the browser                                         |
| The platform's session cookie on the app's requests | Not sent                                                                                                |
| `history.pushState` and hash routing                | Both work                                                                                               |
| Module scripts and `import()`                       | Work, when the platform serves the files with `Access-Control-Allow-Origin`                             |
| Token handed from the shell by `postMessage`        | Works; the shell checks the sender by `event.source`, since every sandboxed frame's origin reads `null` |
| A streamed `fetch` with that token as a bearer      | Works, 3 chunks arrived as written                                                                      |

So an app's frontend is written to three rules: no cookies and no browser storage, the token
comes from the shell, and every call carries it. An app that keeps those rules also works
unchanged on a hostname of its own, which a hosted server can switch to later.
