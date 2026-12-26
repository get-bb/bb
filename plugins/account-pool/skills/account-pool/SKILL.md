---
name: account-pool
description: "Configures and diagnoses Account Pooler, which spreads Claude and Codex threads across several signed-in accounts. Use when adding, re-signing in, ordering, or removing pooled accounts, when a pooled thread hits quota, 429, or login errors, or when changing pool routing, failover, or nested-server behavior."
---

# Account Pooler

Look before changing anything:

```sh
bb pool status --json
bb pool account list --json
```

Then use `bb pool --help` to find the command, and confirm the resulting account
and routing state with the same two reads.

## Rules

- Pass credentials through the sign-in flows or stdin (`--api-key-stdin`,
  `--code-stdin`). `--api-key <key>` leaks the key into process arguments, shell
  history, and transcripts.
- Enable the plugin or change accounts only when the task calls for it.
- After a failed login, use `bb pool account login <id>` to renew the account in
  place. Removing and re-adding it loses its order, pins, and quota history.
- `bb pool bypass <thread-id>` takes one thread off the pool, for features that
  need the machine's own Claude login (Claude in Chrome, claude.ai connectors,
  Remote Control).

## Details

Read [references/accounts-and-routing.md](references/accounts-and-routing.md)
for the full command list, sign-in steps, quota refresh and login errors,
account selection and failover, extra usage and credits, and nested bb servers.
It starts with a table of contents; read the section you need.

A rate-limited pooled turn may be retried by Provider Retry at the pool's
earliest usable time, even without structured quota events from the provider.
`bb provider-retry explain <thread-id> --json` shows its last decision, and
`bb provider-retry status <thread-id> --json` shows what is pending.
