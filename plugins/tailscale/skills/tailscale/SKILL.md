---
name: tailscale
description: "Sets up, checks, and removes access to this bb over the user's tailnet through Tailscale Serve. Use when the user wants to reach bb over Tailscale or at a ts.net address, or when that address stops working."
---

# Tailscale

This plugin serves bb at `https://<machine>.<tailnet>.ts.net`. Anyone on the
tailnet can open it: there is no bb sign-in on this route.

It is an official plugin that isn't installed by default:
`bb plugin install tailscale`.

```sh
bb tailscale status [--json]
bb tailscale setup [--json]
bb tailscale teardown [--json]
```

Run `setup` or `teardown` only when the user asks. Both change the server
machine's Tailscale configuration. Never turn on Tailscale Funnel for bb, which
would make it public; `status` warns when it is on.

## Status

`status` prints the state, the address, whether bb answers at `/health` there,
and what to fix:

- `served`: it works.
- `not-served`: run `setup`.
- `not-installed`, `not-running`, `logged-out`, `needs-approval`,
  `needs-magicdns`, `needs-https`: the user fixes this in Tailscale. HTTPS is
  turned on at `adminUrl`.
- `conflict`: other services use both port 443 and bb's own port.
- `error`: read the message.

`--json` adds `serve` (`port`, `url`, `owner` as `bb` or `adopted`, `funnel`)
and `https` (`ok`, `error`).

## Setup and teardown

`setup` maps port 443 to bb, or bb's own port (such as 38886) when 443 is taken.
It never replaces another service's mapping, and adopts one already made for bb
by hand. If it fails on Linux with an operator message, run
`sudo tailscale set --operator=$USER` on the server's machine first.

`teardown` removes only a mapping bb made. For an adopted one it prints the
`tailscale serve` command to run. Stopping bb or disabling the plugin leaves the
mapping in place, so `teardown` is the way to turn it off.

## As a server route

Once `served`, bb accepts the address without `BB_APP_URL`, and new machines can
use it as the `tailscale` access route. They install over the first working
route: put it first with `bb server access order tailscale`, and see the routes
with `bb server access list`.
