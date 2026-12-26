---
name: bb-account
description: "Signs this bb in to or out of its getbb.app account and checks which account it uses. Use when remote access or bb cloud says it is signed out, when pairing or switching accounts, when asked how to delete a bb account, or after importing a server from another machine."
---

# bb account

The bb account plugin links this server to a getbb.app account and holds its
credential. Remote access (`bb connect`) and hosted services go through it and
never see the credential.

Sign in or out only when the user asks: both change what the whole server can
reach.

## Check

`bb account status [--json]` prints the name, GitHub login, handle, and this
server's label and URL, or `Not signed in`. The JSON is
`{state, revision, account, login}`. `state` is `signed-in`, `signed-out`, or
`profile-pending` (paired, but the account hasn't loaded yet; bb keeps
retrying), and `login` is a browser sign-in still waiting.

## Sign in

- `bb account login [--json]` prints a `https://getbb.app/link?code=XXXX-XXXX`
  link and returns. Give the user the link; they sign in with GitHub on any
  device and approve within 10 minutes. bb finishes on its own.
- `bb account login --wait` blocks until that sign-in is approved, denied, or
  expired, and exits non-zero unless it worked.
- `bb account login --code XXXX-XXXX` pairs with a one-time code from the
  getbb.app dashboard. `bb connect --code <code>` does the same.
- `--base-url <url>` accepts `https://getbb.app` and `https://vibecodethis.site`
  (staging), plus `http://bb.localhost:<port>` in a development build. In a
  source checkout `pnpm dev` sets `BB_DEV_CONNECT_BASE_URL` for you.

Signing in replaces the current account, and revokes this server on the old one
when the account differs. A new sign-in cancels one that is still waiting.

## Sign out

`bb account logout [--json]` revokes the credential, forgets it, and stops
remote access and hosted services. If getbb.app can't be reached, bb still signs
out locally and says so; the user then removes the server from the getbb.app
dashboard. The JSON is `{revocation, status}`.

To stop only remote access and stay signed in, use `bb connect off`.

In the app, Settings → Installed plugins → bb account has the same actions.

## Delete the account

Only the user can, on the getbb.app dashboard (Delete account, then type the
handle). It disconnects every bb on the account, removes paired devices and
connected apps, and releases the handle and addresses. Each bb keeps working
locally.

## Imported servers

A server brought in with `bb server import` starts with bb account and bb
connect held off, so the copy can't use the original's account. Stop the
original, run `bb server allow-connect`, then restart bb.
