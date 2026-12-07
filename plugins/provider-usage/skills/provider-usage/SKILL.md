---
name: provider-usage
description: "Find provider usage limits, such as quota windows, percent used, and reset times, for agent accounts on a machine or in an Account Pooler pool, in the app or from the CLI."
---

# Provider usage

The Provider usage plugin (`bb--provider-usage`) is enabled by default. It shows
usage limits in two places:

- The Provider usage item (chart icon) in the sidebar footer opens a card.
  Right-click it and choose Hide to move it into More; Settings → Appearance →
  Sidebar footer controls every footer item.
- Settings → Installed plugins → Provider usage shows the same data full size.

Choose a machine or an Account Pooler pool from the menu at the top right of the
card; a pool is selected by default when one exists. Each account shows its plan
and, for each usage window, the percent used and the time until it resets.
Accounts that are signed out, plans without reported limits, and failed
refreshes say so (showing the latest same-host, same-account turn reading with
its observation time when available); missing usage is never shown as 0%.

From the CLI:

```sh
bb settings usage [--machine <id-or-name>] [--refresh] --json
bb pool account list --json
```

`bb settings usage` reports only the provider accounts signed in on one machine.
`bb pool account list` reports each Account Pooler account with its quota
windows; it needs the Account Pooler plugin (see the `account-pool` skill).

Claude Code, Codex, ACP agents, and Account Pooler each publish their accounts
through the `provider-usage.v1` RPC contract, which the card reads. Find the
sources, list a source's accounts with input `{}`, then read one account with
input `{"resourceId": "<id>", "refresh": false}`:

```sh
bb plugin rpc list --method provider-usage.v1.listResources
bb plugin rpc call <plugin-id> provider-usage.v1.listResources --input-file <json-path> --json
bb plugin rpc call <plugin-id> provider-usage.v1.getResource --input-file <json-path> --json
```
