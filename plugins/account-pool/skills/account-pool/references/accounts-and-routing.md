# Accounts and routing

## Contents

- Commands
- Sign in and renew a login
- What routed sessions receive
- Quota refresh and login errors
- How an account is chosen
- Active accounts
- Provider errors and failover
- Switch threshold
- Extra usage and Codex credits
- Order accounts
- Plugins in the bb server
- Nested bb servers
- Automatic retries

## Commands

The builtin Account Pooler plugin is disabled by default. Enable it, add Claude
or Codex credentials, and inspect its proxy routes and account quota with:

```sh
bb plugin enable account-pool
bb pool account add --provider claude --login [--label <text>] [--priority <n>]
printf '%s\n' "$CLAUDE_AUTH_CODE" | bb pool account login-complete --session <id> --code-stdin
bb pool account add --provider codex --login [--label <text>] [--priority <n>]
bb pool account login-poll --session <id>
bb pool account login <id>
printf '%s\n' "$ANTHROPIC_API_KEY" | bb pool account add --provider claude --api-key-stdin [--label <text>] [--priority <n>]
bb pool account add --provider claude --api-key <key> [--label <text>] [--priority <n>]
bb pool account list [--json]
bb pool account remove <id>
bb pool account enable <id>
bb pool account disable <id>
bb pool account rename <id> <name>
bb pool account priority <id> <n>
bb pool account reorder <claude|codex> <id>...
bb pool account refresh <id>
bb pool status [--json]
bb pool routing <claude|codex> [--off]
bb pool config
bb pool config set <anthropicUpstreamBaseUrl|codexUpstreamBaseUrl|switchThreshold|accountSelection|parentMode> <value>
bb pool parent [proxy|isolate]
bb pool token rotate --machine <id-or-name>
bb pool bypass <thread-id> [--off]
bb pool thread start --account <id> --project <project-id> --prompt <text> [--model <id>] [--environment <id>] [--json]
bb pool thread switch <thread-id> --account <id> [--json]
bb pool thread route <thread-id> [--json]
```

Every command accepts `--json`. `bb pool <command> --help` prints its options,
including which flags cannot be combined.

## Sign in and renew a login

Claude `--login` starts a PKCE session, prints a browser URL and session ID,
then exits. Pipe the manual callback code to `account login-complete` with that
session ID within ten minutes. Codex `--login` prints a device verification
URL, one-time code, session ID, and an `account login-poll` command that waits
for authorization. The Claude code stays out of process arguments, and either
browser may be on a different machine from the bb server. The plugin settings
page offers the same flows as **Sign in to Claude** and **Sign in to Codex**.

Each account holds its own login. Anthropic and OpenAI refresh tokens are single
use and rotate, so two programs holding one login sign each other out at the
next refresh; the pool therefore never copies this machine's Claude Code or
Codex login, and signing in to the same account the machine uses gives the pool
a separate login. `bb pool account login <id>` (settings: **Sign in again**,
RPC `login.start` or `codexLogin.start` with `{ kind: "relogin", accountId }`)
renews an existing account in place: finish it with `login-complete` or
`login-poll` as above. The account keeps its id, label, priority, enabled
state, pinned conversations, and quota observations; its error clears, and a
disabled account stays disabled. A login for a different account (Claude
account UUID or email, ChatGPT workspace and email) is refused and the stored
login is kept. Use it when a login expires or is revoked, or for accounts
added with the removed `--import`, which shared the machine's login.

## What routed sessions receive

Newly added or enabled accounts are available without a plugin reload. With an
enabled account whose secret file remains readable and valid, matching Claude
Code or Codex sessions receive the pool route and a distinct secret token for
their machine. Claude Code also receives `ENABLE_TOOL_SEARCH=true`, so tool
search stays on through the pool, and
`_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1`, so Opus keeps its 1M context
window instead of the 200k fallback for custom base URLs. Its token is also sent
as `x-bb-account-pool-token` through `ANTHROPIC_CUSTOM_HEADERS`, because a
remote machine's bb proxy replaces `Authorization` with the machine's host key.
Routed Claude Code also receives `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`, so it
neither reads nor refreshes this machine's Claude login. Features that need
that login (Claude in Chrome, claude.ai connectors, Remote Control) stay off in
routed threads; use `bb pool bypass <thread-id>` for a thread that needs them.
Claude Code removes `ANTHROPIC_AUTH_TOKEN` from tool subprocesses in this mode,
so route a nested `claude` explicitly with
`ANTHROPIC_AUTH_TOKEN="$BB_ACCOUNT_POOL_PARENT_TOKEN" claude ...`.
Claude Code skips its served model catalog behind the pool and lists only the
models it cached under a personal login, so the pool also contributes
`BB_CLAUDE_MODELS_URL`. The Claude Code model picker then lists the models
that pooled accounts can use from that hub route, newest first after Claude
Code's default, including newly released ones.
Codex receives `CODEX_OPENAI_BASE_URL` and the secret
`CODEX_POOL_AUTH_TOKEN`; bb applies them as in-memory app-server config.
Codex image generation and editing use the same authenticated pool route.

## Quota refresh and login errors

Tokens are never printed. `status` prunes tokens for unenrolled machines and
shows token timestamps plus recently routed threads whose machines need a
local Claude login before the pool can be disabled safely. Rotation keeps the
prior token valid for ten minutes. Agents should pipe API keys to
`--api-key-stdin`;
`--api-key <key>` is an unsafe compatibility form that exposes the key in
process arguments, shell history, and agent transcripts. OAuth quota refreshes
on add, enable, or re-login of an enabled account and every five minutes while
an account is idle. Usage checks for accounts of the same provider run one at a
time, and a failed or rate-limited check backs off from 30 seconds up to five
minutes (longer when the provider's `Retry-After` asks for it). Before a request
falls back to an account at or above the switch threshold, or is refused, the
pool first refreshes the OAuth accounts at or above the threshold for that
request, at most once every 30 seconds per account, so a plan upgrade or an
early reset takes effect on the next turn. Use `bb pool account refresh <id>` to
request an immediate refresh for one account.
For an OAuth account in error, `refresh` also forces a new token with the stored
refresh token and clears the error when that succeeds, so a spurious error does
not require logging in again.
When the token endpoint rejects an OAuth refresh token (HTTP 400 or 401), the
pool stores a SHA-256 fingerprint of that token, never sends it again on its
own, even after a restart, and keeps serving the stored access token. The
account enters error once that access token expires or upstream rejects it; an
API key enters error when it is rejected. `bb pool account login <id>` replaces
the login and clears both the error and the stored fingerprint.
`bb pool account enable` clears the error, but an unchanged rejected refresh
token puts the account back in error as soon as its access token has expired;
`refresh` is the command that retries it. A 401
or 403 on a freshly refreshed OAuth token is treated as an upstream failure
instead: the request gets HTTP 503, and that token is held out of routing for
one minute.
Account tables add columns for observed model-family buckets; JSON status
exposes their utilization, reset, status, observation time, and source under
`familyWeekly`. Selection routes a request away from an account whose requested
family is at or above the switch threshold while retaining it for other
families. A present `metadata.user_id` account
UUID is aligned with the selected OAuth account. Use `bb pool config` to
inspect the full routing configuration and
`bb pool config set <key> <value>` to update one value. The upstream URL keys
are QA-only overrides; `switchThreshold` must be greater than 0 and at most 1.

## How an account is chosen

Accounts run sequentially per provider: lower priority numbers first, with ties
following the order accounts were added. New conversations use the current
account until it reaches the switch threshold or fails; the pool then advances
to the next eligible account and wraps at the end. It keeps using that fallback
even when an earlier account recovers. Existing conversations stay pinned, even
past the switch threshold, until the provider refuses their account; a
conversation that inherits its parent's pin follows the same rule. Short temporary rate limits wait on the same
account once; longer holds return Retry-After for pinned conversations while new
conversations can advance. A model-family limit detours only requests for that
family without moving the session's main pin or the provider cursor.

`accountSelection` (default `stay`; settings: **Account selection**)
can replace that rotation for new conversations and failovers:

- `first` picks the first eligible account in priority order, so new
  conversations return to an earlier account as soon as it is back below the
  switch threshold.
- `spread` picks the eligible account with the fewest conversations used in
  the last hour, then the most weekly quota left relative to the time until
  that window resets (an account with no weekly reading counts as on pace).
- `expiring-first` picks the eligible account whose longest limit window (the
  weekly window for Claude and Codex) resets soonest, so quota about to expire
  is spent first. Accounts with no known or an already passed reset sort last.

Ties keep the priority order. The switch threshold, pins, family detours and
retries work as above. When a request leaves an account after an HTTP 408, 500,
502, 503, 504 or 529 response or a connection failure, these options sort that
account last for one minute, so `first` does not try a failing account on
every new conversation. A successful response on the account ends the minute
early.

## Active accounts

Accounts new conversations start on are `active: true` in
`bb pool status --json` and `bb pool account list --json`, the Active column of
`bb pool account list`, and an Active badge in settings:

- With `stay`, the current account per provider is active. No account is
  active until the provider's first routed request succeeds.
- With `first` and `expiring-first`, the account the next new conversation
  would start on is active.
- With `spread`, every account new conversations are spread across is active:
  the eligible accounts that are not held by a rate limit or sorted last after
  a failure.

## Provider errors and failover

An HTTP 408, 500, 502, 503, 504 or 529 response, or a connection failure,
before the response starts, retries a pinned conversation on its own account
first: up to twice, after 1 and then 2 seconds, or after the response's
`Retry-After` when that is at most 20 seconds. Prompt caches stay with the
account, so a move would rewrite the whole cached context. When the retries
fail, or the wait is longer, the request fails over to the next account, and
the session's pin moves to the account that served it, where its context is now
cached. Conversations without a pin fail over at once. The cursor
and session pins survive hub restarts. Session pins expire after 30 idle minutes,
and the pool retains the 4,096 most recently used pins.

## Switch threshold

The switch threshold is a preference, not a cutoff. New conversations go to
accounts below it first, and existing conversations keep their account past it.
When no account below it is available, accounts at or above it keep serving
until the provider refuses them; refused accounts with extra usage or Codex
credits come after those.
Where the provider reports a window status, `rejected` decides whether it
refused the window; a window without a status counts as refused from 100
percent utilization. The pool answers with its own HTTP 429 only when no
account can serve. Its `Retry-After`, the time in its message, and
`provider-retry.v1.availability` count only refused windows, and `account list`
and `status` report `exhausted` only for an account the provider refused.

## Extra usage and Codex credits

Claude accounts with an exhausted subscription window remain eligible as a
fallback when Anthropic reports extra usage enabled with remaining allowance,
or an allowed overage response header. Accounts the provider still accepts are
preferred, including for conversations pinned to an extra-usage fallback; those
conversations return to subscription quota when it recovers. Before using
extra usage, the pool rechecks OAuth accounts at or above the switch threshold (at
most every 30 seconds).
Disabled, spent, or unobserved extra usage does not override subscription limits.
This does not enable extra usage or change spending limits on Claude.
`account list` and `status` show an Extra usage column; JSON and the corresponding
plugin RPCs expose `extraUsage` with status, observation time, and source.
This state survives hub restarts. Model entitlement differences between plans
are not inferred from missing quota buckets.

Codex credits use the same fallback policy and availability pill. The pool reads
`credits.has_credits` and `credits.unlimited` from usage responses and the
corresponding `x-codex-credits-*` headers. Credit-only updates are accepted;
omitted fields preserve prior observations. Workspace hard stops (the
`workspace_{owner,member}_{credits_depleted,usage_limit_reached}` limit types) block routing even below the subscription switch
threshold and survive restarts. A reached spend control blocks credit fallback. Included requests can still route when a current plan window shows capacity and no applicable window is exhausted. Other limit types, including unknown ones, do
not restrict the account. A refreshed allowance or spending-control observation can
clear the matching restriction. JSON account/status responses expose
`usageRestriction` (reason and optional reset time); the pool does not change
workspace spending controls or purchase credits. Availability is not current
billing activity.

## Order accounts

Drag an account’s handle in Account Pooler settings (or focus the handle and use
Space, arrow keys, and Space again), or
`bb pool account reorder <claude|codex> <id>...`, to set the complete order for
one provider. Include disabled accounts too. Reordering changes the next failover
sequence without moving the current account. `bb pool account priority <id> <n>`
sets an individual priority; the same operations are available through the
`account.reorder` and `account.setPriority` plugin RPCs.

## Account-specific threads

To start a thread pinned to one specific Claude or Codex pool account instead of
automatic pool selection, click **New thread**, which opens beside the current
thread, and pick one under **Start with a specific account**
(each account opens in its own route and draft, so separate windows can compose
for different accounts side by side) or run:

```sh
bb pool thread start --account <account-uuid> --project <project-id> --prompt "..."
bb pool thread switch <thread-id> --account <id> [--json]
bb pool thread route <thread-id> [--json]
```

The model picker lists the chosen account's own models, so a model that only one
account can use shows there and nowhere else. Automatic pool threads keep the
shared list. `bb provider models claude-code --thread <thread-id>` prints the
list for a thread.

Other plugins call the same operations through the `PoolThreads` service
(`account-pool/threads`): `prepare`, `start`, `switchAccount`, and `route`.

Antigravity and Grok Build appear in the same list when bb offers them. They are
not pool accounts: a thread started there uses that provider's own login on the
machine, and Account Pooler neither routes it nor names an account for it. A
button shows the name set for that login in the Usage panel, or the provider's
own name when there is none or connected machines disagree. If bb reports that
the provider is signed out, the page shows its sign-in step. From the CLI, use
`bb thread spawn --provider acp-antigravity` or `--provider acp-grok`.

Account-specific threads persist their binding in thread plugin metadata before
the first turn dispatches and route through a per-thread hub URL. They never
silently fail over to another pool account or move the pool's global active
account. If the chosen account is disabled, removed, rate-limited, quota-exhausted,
bypassed, or if Account Pooler is disabled or fails to contribute its required
route marker, the turn fails closed rather than falling back to another account
or the machine's default login. `bb pool thread route` reports
requested (`binding`) and last confirmed (`lastServed`, recorded only after an
accepted model request; counting tokens does not confirm it) identity separately.
The thread header shows the provider and account name, such as "Codex Work", and
its tooltip says when that account was last confirmed. An ordinary thread shows
the account that last served it, marked "Automatic", and names no account until
its first reply is served.

**Switch account** in the thread header, or `bb pool thread switch`, moves an idle
Claude or Codex thread to another account of the same provider. The conversation
stays: the next message resumes the same session on the new account under the
rules above. A thread cannot change provider, so an account of the other provider
continues in a new thread that references this one. Existing forks and child
threads keep the account they started with.

Forks and side chats of such a thread keep its account and the same rules, and so
do child threads and other threads its agent starts. A new thread that names its
own account (`bb pool thread start`) keeps that one. bb refuses a new thread when
its parent and the agent starting it require different accounts, or when its
provider cannot use the inherited account. Moving an existing thread under
another parent does not change its account.

bb does not generate titles for these threads, or commit messages in an
environment one of them works in, because AI services choose their own account:
the thread is named after its first message until you rename it, and the commit
gets bb's standard message. Deleting a thread removes its routing records; ones
deleted while Account Pooler was off are cleaned up when it next starts.

Account selection supports Claude Code and Codex accounts managed by this pool.
Providers outside Account Pooler (such as Antigravity/ACP or Pi) and nested
servers in `parent proxy` mode do not expose selectable per-thread accounts.

## Plugins in the bb server

A plugin that calls a model API from inside the bb server, such as bb harness,
asks for a route with the discoverable `account-pool.v1.route` RPC, naming the
model API it speaks: `{ api: "anthropic-messages" }` for the pool's Claude
accounts, served at `<baseUrl>/v1/messages`, or
`{ api: "openai-codex-responses" }` for its Codex accounts, served at
`<baseUrl>/responses` over HTTP (no WebSocket), with the ChatGPT account id
added by the hub. It answers `routed` with the base URL and a bearer token that
belongs to the calling plugin, or `unavailable` while that routing is off or no
account can serve. Only plugins may call it; the app and
the CLI are refused. `bb pool status` lists the token as `plugin-<plugin id>`
beside the machines. The token survives the machine pruning and is removed when
its plugin is no longer installed.

## Nested bb servers

A bb server started from inside another bb server's thread inherits that parent's
pooler routing through its environment. The parent contributes
`BB_ACCOUNT_POOL_PARENT_URL` and `BB_ACCOUNT_POOL_PARENT_TOKEN` alongside the
provider routing variables, and the nested server enables the pooler on first run
when it sees them.

`bb pool parent` reports the detected parent, the current mode, and which
providers the parent can serve. `bb pool parent proxy` and `bb pool parent
isolate` set the mode; `bb pool config` shows it as `parentMode`.

In `proxy` mode the nested server runs its own hub and mints its own machine
tokens, forwarding pooled traffic upstream with the parent's token, so the
parent's token is never handed to the nested server's agents. It reads the
parent's `/availability` endpoint and contributes routing only for providers the
parent can actually serve; if the parent is unreachable it contributes nothing
and neutralises the inherited values rather than pointing agents at a dead hub.

In `isolate` mode the nested server contributes empty routing variables, which
overrides the inherited values so threads fall back to that instance's own
accounts or to each provider's own credentials.

Proxied traffic authenticates as the parent machine's token, so `bb pool status`
on the parent attributes it to the parent host rather than to the nested
instance.

## Automatic retries

Provider Retry discovers Account Pooler’s `provider-retry.v1.availability` RPC. It accepts `{ threadId, requestId }` and reports `not-routed`, `ready`, `blocked` with `retryAt` in epoch milliseconds, or `unavailable` with a reason. Pool routing must have been recorded when the provider environment was prepared. The request must still be the thread’s latest request; its recorded model determines which quota windows apply. The pool uses the same recovery calculation for its HTTP 429 response and this RPC. Parent pools expose the authenticated `/retry-availability?provider=claude|codex&family=<family>` endpoint.

The retry plugin remains responsible for queueing, maximum waits, and attempt limits. Inspect a skipped decision with `bb provider-retry explain <thread-id>` and pending work with `bb provider-retry status <thread-id>`.
