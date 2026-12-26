# Subscription usage

Check usage with `bb settings usage --machine <id-or-name> --json`, or
`bb.sdk.system.usageLimits({ hostId, providerId })`. Missing credentials,
rejected keys, and collection errors show as unavailable, never as zero.

A custom agent reports usage only with `providerUsage: true` and the matching
`dialect`. Its launch `env` values win over the machine's.

## OpenCode Go (`acp-opencode`)

Needs OpenCode and a Go subscription on the machine. Sign in to Go in OpenCode
there, then refresh. bb reports Go's five-hour, weekly, and monthly usage and
reset times, not local token totals or other providers' subscriptions.

bb looks for credentials in this order:

1. `OPENCODE_API_KEY`.
2. The OpenCode 2 database, `$XDG_DATA_HOME/opencode/opencode.db`: the API key
   or official Console OAuth credential OpenCode selects for each integration,
   `opencode-go` before `opencode`.
3. Only when there is no OpenCode 2 database: the active official Console
   account in the OpenCode 1 database, then `OPENCODE_AUTH_CONTENT` or
   `$XDG_DATA_HOME/opencode/auth.json`. OpenCode 2 imports `auth.json` once at
   upgrade and never reads these again.

`XDG_DATA_HOME` defaults to `~/.local/share`. bb only reads the database, so
OpenCode itself must refresh an expired Console session. OpenCode 2 OAuth needs
the device sign-in method and the account and organization metadata of the
official Console. A shared `opencode` key works when Go is subscribed.

## Antigravity (`acp-antigravity`)

Needs `agy` 1.5.22 or later, signed in with `agy acp --login`. bb runs
`agy usage --json`, which starts no conversation, and shows model-group quotas
and reset times as the percentage used. It skips disabled and count-only buckets
and doesn't guess a plan or account.

- Signed out: `unauthenticated`.
- Older than 1.5.22: an error that asks for an update.
- Any other failure: a fixed message that points to `agy usage`.

A custom entry, including one that replaces the detected agent, needs
`providerUsage: true`, and `dialect: "antigravity"` when its command isn't named
`agy`. Its command must accept `usage --json` as well as `acp`.
