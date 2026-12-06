# Slice 1: sign in, open an app and use it together

The first slice proved three boundaries: a browser signs in to the platform, the platform
passes a checked call to an app, and one app can use another's public API. The same platform
starts from source or from a single npm package.

## How we know

- In `package/test/scenario.test.ts`, Ada sets up a workspace and invites Bea. Both open
  Machines. Ada shares her computer; it appears in Bea's open frame. Ada stops sharing and
  removes Bea. Bea's session ends. This runs against the installed tarball in each selected
  browser.
- In `platform/test/browser-suite.ts`, two people open Hello, see live updates to the
  same counter, and exercise frame navigation, themes and sandboxing.
- In `platform/test/router.test.ts`, Hello tests the three refusals: an unsigned call
  straight to its backend; a call without the required permission; and an app trying to call
  another app's private operation.
- In `platform/test/backend-calls.test.ts`, one app calls and follows another's public
  API. Python fixtures also exercise the wire without app-kit.

## What it leaves out

Only the frontend is sandboxed. A backend runs as the platform user, so installing an app
means trusting its code. A box is one workspace. Apps keep their own data and go through the
router for each other's APIs. See [what-is-left.md](what-is-left.md) for the gaps still open,
[checks.md](checks.md) for how to run the tests, and [protocol/](protocol/) for the contract.
