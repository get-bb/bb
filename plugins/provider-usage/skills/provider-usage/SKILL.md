---
name: provider-usage
description: "Finds how much Claude, Codex, or other provider quota is used and when it resets, on a machine or in a pool."
---

# Provider usage

```sh
bb settings usage [--machine <id-or-name>] [--refresh] --json
bb pool account list --json
```

To rename an account, use Rename beside its name in the card,
`bb pool account rename <id> <name>` for a pooled account, or this call with input
`{"id": "<plugin-id>:<resource-id>", "name": "<name>"}` for any listed account:

```sh
bb plugin rpc call bb--provider-usage renameAccount --input-file <json-path> --json
```

`bb settings usage` covers only the accounts signed in on one machine. Pooled
accounts are listed separately by `bb pool account list`, which needs the
Account Pooler plugin (see the `account-pool` skill). Check both before saying
what is left.

Missing usage is not 0% used. Signed-out accounts, plans that report no limits,
and failed refreshes each say so; report them that way.

## In the app

- The Provider usage item (chart icon) in the sidebar footer opens a card. Its
  menu picks a machine or a pool; a pool is chosen first when there is one,
  followed by providers on this machine that the pool does not cover, such as
  Antigravity.
  Settings → Appearance → Sidebar footer shows or hides the item.
- Settings → Installed plugins → Provider usage shows the same data full size.

## From a plugin

Claude Code, Codex, ACP agents, and Account Pooler each publish their accounts
through the `provider-usage.v1` RPC contract. Find the sources, list a source's
accounts with input `{}`, then read one with
`{"resourceId": "<id>", "refresh": false}`:

```sh
bb plugin rpc list --method provider-usage.v1.listResources
bb plugin rpc call <plugin-id> provider-usage.v1.listResources --input-file <json-path> --json
bb plugin rpc call <plugin-id> provider-usage.v1.getResource --input-file <json-path> --json
```
