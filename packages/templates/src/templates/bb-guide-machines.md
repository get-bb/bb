---
kind: instruction
title: bb Guide — Machines
summary: Command reference for listing and targeting execution machines.
intent: Explain execution-machine discovery and selection from the CLI.
editingNotes: Keep the user-facing noun machine; internal APIs and types use Host.
---

Machine commands

A host is an identity and daemon connection. A machine is a host with a
provider-owned lifecycle. The local host has no machine provider. Every other
host is a machine, including existing machines enrolled with the built-in
`manual` provider (Manual machine setup). Add machines under Settings → Machines
or from the composer machine picker.

One machine runs the bb server. It stores threads, the database, and settings,
and every other machine and app connects to it. Settings → Machines badges it
`server` once there are several persistent machines, and `bb machine list` shows
`server` in its Role column. Keep the server machine on: while it is asleep or
off, nothing can reach bb and running threads may stop. The server machine
cannot be removed.

The server listens on loopback by default. Remote execution machines need
a server access provider: paired bb Connect, or a configured direct URL reachable
from the target, such as a private Tailscale Serve URL. A configured URL alone
does not prove reachability.

  bb machine list                         List persistent machines with role, ID, type,
                                          kind, OS, connection status, and relative
                                          last-seen time
    --all                                 Include disposable provider sandboxes
    --json                                Print the raw host list
  bb machine providers                    List installed machine providers
    --json                                Include inputs schemas and policy
  bb machine create --provider <id>       Create a standalone machine
    --key <idempotency-key>               Reuse this creation on retries
    --inputs <JSON>                       Non-secret provider inputs
    --no-wait                             Return the creating host ID immediately
    --json                                Print the created machine as JSON; with
                                          --no-wait, a manual machine also carries
                                          its enrollment command
  bb machine enroll --bootstrap-file <path>
    --bootstrap-env <NAME>                Alternative private bundle source
  bb machine show <id-or-name>            Show machine details
  bb machine rename <id-or-name> <name>   Rename a machine
  bb machine set <id-or-name>             Set a machine's type or offline warning
    --kind <kind>                         laptop, desktop, server or cloud; detected
                                          goes back to the detected type
    --warn-when-offline <on|off|default>  Whether the sidebar warns while it is offline
    --json                                Print the updated machine as JSON
  bb machine retry-update <id-or-name>    Retry a pending daemon update now
  bb machine reconcile <id-or-name>       Reconcile compute with core’s recorded state
  bb machine suspend <id-or-name>         Suspend a provider-managed machine
  bb machine resume <id-or-name>          Resume a machine (already active is a no-op)
  bb machine retry-cleanup <id-or-name>   Retry failed teardown now with a fresh retry budget
  bb machine remove <id-or-name> [--yes]  Revoke and remove a machine
    --force                               Finish removing a disconnected machine whose
                                          environment cleanup failed; the provider's
                                          removal still runs
  bb machine provider-cli status <machine>
  bb machine provider-cli install <machine> <provider-id>
    --action <install|update>

Each machine reports what it is when its daemon connects: `kind` is `laptop`,
`desktop`, `server` or `cloud` (any machine a provider created, and any VM or
container), `os` names the operating system and Linux distribution
(`family`, os-release `id` and `idLike`, `name`, `version`), and `model` is
the hardware model, such as `MacBook Air`. They stay set while the machine is
offline, and are null for a machine that has not connected since bb learned to
read them.

`bb machine set --kind` overrides the detected type: `kind` is the type in effect,
`detectedKind` what bb detected, and `kindOverride` your choice (null follows
detection). The sidebar warns while a machine is offline unless
`warnWhenOffline` is false: by default it is off for laptops, which are often
closed, and on for every other type. `--warn-when-offline on|off` sets
`notifyWhenOffline` for that machine; `default` clears it. Settings → Machines →
a machine has the same controls. A failed cleanup always warns.

`bb machine show` includes `threadStorageRootPath` from the latest daemon
session without waking the machine (null before the first session).
`bb machine list --json` includes lifecycle phase, progress, and any suspension
or resume error.

Each machine has a permission limit: the highest permission mode any thread on
that machine can run with. The default is Full Access. A thread that asks for
more resolves down to the limit, and a provider that supports no mode under the
limit cannot run there. Set it in Settings → Machines → the machine → Permission
limit. There is no CLI or SDK command to set it, and a paired machine cannot set
it for any machine, so a sandbox machine can stay at Full Access while your
laptop stays lower. `bb machine list --json` and `bb machine show` report the
current limit.

Standalone create does not create a thread or environment. Omit inputs to use the
provider defaults; supply JSON when its schema requires additional values. Omit
`--key` to let the server generate one, or supply a stable key for retries.
Creation is durable: `--no-wait` returns the creating host ID immediately;
otherwise the CLI polls that host until active. SIGINT stops following and
exits 130 while creation continues. `bb machine list` includes machines still
being created. Use `bb machine show <host-id>` to inspect progress and
`bb machine remove <host-id>` to cancel and clean up. The SDK provides
`hosts.experimental_create`; pass `wait: false` to receive the creating host and
poll it with `hosts.get`. Aborting a caller signal never cancels the server
operation. A connected daemon does not yet imply an agent-ready checkout and
authenticated provider: thread startup does not install or update agent CLIs or
probe authentication, so use `bb machine provider-cli` for that.

Suspend and resume are available only when the machine provider implements
both operations. Suspending interrupts active turns and closes terminals before
saving; interrupted turns are never reported successful, so submit a new turn
after restore. `bb machine suspend` polls until the machine is paused, and
`bb machine resume` waits for the provider restore; resume does not rerun
environment setup. `bb machine reconcile` / `hosts.experimental_reconcile` is an
explicit request, not a timer: for a machine core records as suspended, it runs
the provider's save-and-stop operation, and the CLI polls until completion.
Active machines and lifecycle operations already in progress are left alone.
Failed provider teardown retries after 1, 2, 4, and 8 minutes. After five
failed attempts the machine needs recovery: its lifecycle message starts with
"Needs recovery", `lifecycle.teardown.needsRecovery` is true, `bb machine list`
prints a retry-cleanup hint, and teardown keeps retrying once an hour so an
orphaned cloud machine is still deleted. A machine waiting on an environment
whose cleanup needs recovery also needs recovery: it shows that environment's
message, `lifecycle.teardown.blockedByEnvironmentId` names the environment, and
`bb machine list` tells you to run `bb environment cleanup <id> --recover`. Retry cleanup is
accepted only for a retiring machine whose provider teardown failed; it resets
the five-attempt budget and retries now. `bb machine remove` and
`bb machine retry-cleanup` (`hosts.delete`, `hosts.experimental_retryCleanup`)
answer `progress: "complete"` once the machine is gone and `"in-progress"` while
teardown is still running; both exit 0. When the provider teardown or
environment cleanup fails they fail with `machine_teardown_failed` (HTTP 502)
and exit non-zero; the machine stays removing and bb keeps retrying the
teardown on that schedule. `bb machine remove --force` / `hosts.delete({ hostId, force: true })`
finishes removing a persistent machine that is disconnected and whose
environment cleanup failed, for example because the computer no longer exists:
it marks the machine's environments destroyed without running their teardown on
the machine (files stay on its disk), then runs the provider's removal and
revokes the machine. It is refused (409) while the machine is connected,
before teardown has failed, or when no environment cleanup is blocking removal;
use retry cleanup then.

Machines installed from Settings run as launchd or systemd services with
`--auto-update`: when the server is upgraded, each daemon updates its private
bb install to match and restarts. A daemon never downgrades. Use Settings →
Machines or `bb machine retry-update` to retry a failed update now. To opt out,
remove `--auto-update` from the launchd plist or systemd user unit and reload
that service; foreground `bb-app host-daemon` runs leave it off unless you pass
`--auto-update`.

Application logs rotate in `logs/server.N.log` and `logs/host-daemon.N.log`
under the selected data directory. Startup errors, crashes, and other output
that bypasses the logger are appended to `logs/server-stdio.log` and
`logs/host-daemon-stdio.log`; a file over 10 MB is renamed to `-stdio.1.log`
when its service starts, and that file keeps only its last 10 MB. Follow them with `tail -F`.

Server sweeps

The server retries background sweep items that fail (for example an
environment cleanup step or a retention pass) after 1, 2, 4, 8, 16, 32, and 60
minutes. After eight failed attempts an item needs recovery: it keeps retrying
once an hour, and the first success clears it. `bb server sweeps retry` gives it
a fresh budget and runs it on the next sweep. Other items keep running.

  bb server sweeps                        List failing sweep items and their state
    --json                                Print machine-readable JSON output
  bb server sweeps retry                  Run every item that needs recovery again
    --json                                Print machine-readable JSON output

SDK: `experimental_server.sweepFailures()` and
`experimental_server.retrySweepFailures()`.

Updates commands

One consolidated view of bb and provider CLI updates across machines — the
CLI counterpart of Settings → Updates.

  bb updates [status]                     Show bb-app and provider CLI update status for
                                          every persistent machine
    --machine <id-or-name>                Limit to one machine (including a sandbox)
    --json                                Print the aggregate as JSON
  bb updates apply                        Run every available provider CLI install/update,
                                          one at a time
    --machine <id-or-name>                Limit to one machine
    --json                                Print per-target results as JSON
  bb updates app [status]                 Show whether bb can update itself, the available
                                          version, how long a source checkout has been
                                          behind origin/main, and the last result
    --json                                Print the status as JSON
  bb updates app apply                    Download the update and restart bb into it
    --yes                                 Update without asking about running threads
    --when-idle                           Wait for running threads to finish instead
                                          of interrupting them
    --no-wait                             Return once the update starts
    --json                                Print the final status as JSON
  bb updates app cancel                   Skip a waiting update until a newer version
                                          appears
  bb updates app auto [on|off]            Show or set automatic updates: check every
                                          hour and install once no thread has run
                                          for 15 minutes
  bb updates app dismiss                  Mark the last update result as seen

The sidebar update button counts provider CLI updates alongside bb and plugin
updates. To leave them out, for example when an organization manages agent
CLIs, turn off "Show provider CLI updates in the sidebar" on Settings → Updates
or run `bb settings ui set sidebar.updates.providerCli false`. Settings →
Updates and `bb updates` still list them.

`bb updates app apply --when-idle` updates at
once when no thread is running.
Otherwise the server schedules the update and the command returns, so an agent
can run it from its own thread; the server starts the update after every thread
has stayed finished for a few seconds, and waits again if one starts during the
download. The schedule lasts until bb restarts. `bb updates app auto on` (the
"Restart and update bb automatically" switch on Settings → Updates) makes bb
check for an update right away, 30 seconds after it starts, and every hour,
and schedule what it finds, so it restarts into the update once no thread has
run for 15 minutes (a requested update waits only a few seconds, and
`apply --when-idle` while an automatic update waits shortens its wait to
that); `off` stops the checks and drops a waiting update. It does not start a
version whose last update attempt failed, or one you skipped with `cancel`,
until a newer one appears; you can still update to it by hand. Without
`--when-idle` or `--yes`,
apply asks before interrupting running threads and fails without a terminal.
Updating restarts bb, which interrupts running threads; with the
`resumeThreadsAfterRestart` general setting on they resume after the update, and
the prompt and the `threads_running` error say so.

Once bb decides to restart into an update, new sends
wait in the thread's queue (`sending after bb restarts to update` in
`bb thread queue`) and go out after the restart, behind any resume; if the
update is deferred, cancelled, or fails they go out at once.

`bb updates app apply` also updates a server hosted by the desktop app, restarting
that hosting app through its native updater. It never updates the desktop you
are viewing from unless that desktop hosts this server.

`bb updates apply` covers provider CLIs only. It exits non-zero, with or
without `--json`, when an install fails or a connected machine's provider
status cannot be read; `bb machine provider-cli install` exits non-zero when
its install fails. `bb updates app apply` updates
bb itself when it was started from `npx bb-app` (or a global `bb-app`) without
`--no-in-app-updates`: it installs the new version next to the running one and
restarts into it. It does not roll back if the new version fails to start.
Desktop users update through the desktop app's relaunch, and `bb-server` cannot
update itself. Connected daemons follow the server version automatically.

Targeting machines

For source installs, `bb updates` shows the checkout commit and explains manual
Git updates when no update shim is running. It does not compare that checkout
with npm releases. Failed or unavailable release checks show “Latest unknown”;
“Up to date” requires a successful check.

Machine selectors accept either an exact machine ID or an unambiguous machine
name. `--host` is an alias for `--machine`.

  bb thread spawn --project <id> --machine <id-or-name> --prompt "..."
  bb thread spawn --project <id> --new-machine <provider-id> --prompt "..."
    --machine-inputs <json>
  bb project create --name "..." --root <path> --machine <id-or-name>
  bb project source add <projectId> --machine <id-or-name> --path <path>

For thread spawning, machine targeting works with an unmanaged folder path,
a new managed worktree, or the personal folder. Do not combine it with an
existing environment ID: the reused environment already selects its machine.
`--new-machine` creates through a machine provider and always needs an explicit
`--environment-provider <id>`; machine providers do not choose an environment.
Use `--environment-inputs <json>` for environment configuration, separately from
`--machine-inputs <json>`. Machine inputs are persisted and readable by
plugins; never put secrets there. Store credentials in plugin settings and pass
only non-secret configuration or references.

An environment provider that composes its own machine, such as
`modal-sandbox`, chooses that machine:
`bb thread spawn --project <id> --environment-provider modal-sandbox --prompt "..."`
creates the machine, prepares the project checkout, and runs environment setup.
Machine selectors are refused, and `--machine-inputs <json>` configures the
machine (for example `{"preset":"Large","image":"Node 22"}`). Progress and
failures appear in the thread's provisioning details; if cloning fails, the
machine remains available for retry or explicit removal.

When `--new-machine` or a composed provider needs a project checkout, core
clones the project's Git remote and registers a source on the new machine
before creating the environment. Existing sources are reused, and a completed
checkout whose remote matches is registered instead of cloned again; a
conflicting target is refused. bb owns a checkout it cloned (here or with
`project source add --clone`), so environments in it run `.bb-env-setup.sh`
and `.bb-env-teardown.sh`. The project needs a Git remote and the machine needs
Git access to it. Choosing Personal folder does not clone a project.
Standalone `bb machine create` does not set up a project source and remains
available until explicitly removed. Machines created for threads retire after
their last live thread is archived when the provider declares them ephemeral.

For project creation and sources, `--root`/`--path` refers to a path on the
selected connected machine. Omit the selector to keep the existing local CLI
machine fallback (normally the server machine). Pass `--clone` to source add
instead of `--path` to clone the project's Git remote there; `--remote-url` and
`--target-path` optionally override the clone inputs.

## Server access

Machines and apps reach this server over routes: every access provider that is
set up, in order. Routes are advertised to machines only with the
`serverRoutes` experiment (on for early adopters); while it is off,
`routes` is empty, `local-network` is unavailable and each machine uses only
the URL it was installed with. Settings → Machines → How devices reach this server
lists each route with its status and address, and offers the others from
**Add a route**; the CLI is
`bb server access list|add <id> [url]|remove <id>|order <id...>` (`--json` for
`{serverId, routes, serverAccess}`). Routes:

- `local-network` (Local network, not added by default): bb also listens on
  this computer's private LAN addresses (`http://192.168.x.y:<port>`); no
  restart. It opens only while sign-in is required
  (`bb access require-sign-in on`); until then its status says so. Devices on
  the network still sign in, but the traffic is plain HTTP, so add it only for
  a trusted network; remove it from its ⋯ menu or with
  `bb server access remove local-network`. Starting bb with
  `--server-bind-host 0.0.0.0` already listens everywhere.
- Plugin providers, such as `connect` (bb connect, `<handle>.getbb.app`) and
  `tailscale` (the Tailscale plugin's Serve address,
  `https://<machine>.<tailnet>.ts.net`; machines must be on the same tailnet).
  Each is a route while its plugin reports it available; set it up or turn it
  off in the plugin's settings (Manage).
- `direct` (Manual): your own URL, from **Add a route** or
  `bb server access add direct https://bb.example.com`; an unset value uses
  BB_EXTERNAL_URL. Remove it from its ⋯ menu or with
  `bb server access remove direct`.

`bb server access order` puts the listed ids first. A route that needs setup
or is unavailable is skipped. While `serverRoutes` is off, the rest follow
plugin install order with Manual last. With it on, the default order is local
network, private overlay (for example Tailscale), relay (bb connect), then
custom. A new machine is installed with the first working route in that order,
and with Local network only when nothing else works; each
connected machine then receives every route with its own credentials when its
session opens, and is shown "via <route>" in Settings → Machines and the Route
column of `bb machine list`. Each time a machine connects it probes every route
(`/health` with a matching `serverId`, 2 s timeout) and uses the first that
answers, giving each better-ranked route a 500 ms head start. It stays on that
route until the connection drops and then picks again, so when its route stops
answering a machine moves to the next route that answers, keeping its session
if it reconnects within 30 seconds. Machines remember learned routes in
`server-routes.json` in their data directory, so a restart starts on the best
one. Attachments and daemon updates always use an encrypted route (HTTPS, such
as bb connect) unless the server offers only
its local network. The server has a
stable id (`serverId` in `bb status --json`, `bb server access list --json`
and `/health`) that moves with `bb server move`. An available route's hostname is
accepted by the server's host and origin checks without BB_APP_URL (a plugin
route's, such as Tailscale's, even with the experiment off). The server
remembers the admitted addresses across restarts, keeps one through a failed or
timed-out availability check, and drops it when the provider answers that it is
unavailable or needs setup, the route is removed, or its plugin is disabled or
removed.
`bb settings show --json` includes fresh provider availability; failed or
timed-out checks report unavailable. Machines use these routes for ongoing
runtime requests, including account-pool endpoints. A machine on bb connect access holds
a getbb.app machine credential that `bb machine remove` revokes; if that
revocation fails, the machine is still removed and the response carries a
warning (printed to stderr) to revoke the machine in the getbb.app dashboard.

Remote access through getbb.app comes from the bundled bb account and Connect
plugins: `bb account login|status|logout` signs this server in (bb-account
skill), and `bb connect status|on|off|expose|unexpose|unexpose-all|shares`
serves it at `<handle>.getbb.app` and shares HTTP ports from any enrolled host
(share-server-links skill). `bb connect servers` lists every bb on the account.
`bb connect machine-code` mints a one-time, 10-minute code that pairs the bb
mobile app (also shown under Settings → Mobile → Add mobile device); `--json`
prints `{code, serverUrl, apex, expiresAt}`. Without an installed bb, pair a
dashboard code with `npx -p bb-app@latest bb connect --code <code>`.

## Sign in other devices

Sign-in is optional until it is turned on. It needs the `serverRoutes`
experiment (`bb settings experiment serverRoutes true`, or Settings →
Experiments; on for early adopters), which adds Settings → Devices; it is
enforced only while that experiment and Require sign-in are both on. Turning
the experiment off, or on again, also turns Require sign-in off. With either off (the default), a request without a credential is let in as it always was, and a
stale or foreign credential is ignored. With it on, every request needs a
credential and bb trusts no request for its address, so a reverse proxy or TCP
forwarder on the server machine cannot hand strangers access. On the server
machine the CLI, agents and scripts present the local token from
`<data dir>/local-access-token` (mode 0600), which the CLI reads for a loopback
`BB_SERVER_URL`; set `BB_DATA_DIR` when the server uses a non-default data
directory. Without a credential the API then answers 401 `unauthenticated`.

- `bb access require-sign-in [on|off] [--json]` shows or changes the setting
  (also Settings → Devices → Require sign-in). Turning it on while the
  `serverRoutes` experiment is off is refused with 409
  `server_routes_experiment_disabled`, and a caller that isn't signed in is
  refused with 409 `sign_in_this_device_first`, so turning it on never locks
  out the caller: the server machine's CLI uses the local token, Settings →
  Devices signs its browser in with a pairing code first, and a CLI on another
  computer that isn't signed in pairs itself first. Machine
  credentials cannot change it. The Local network server route only opens
  while it is on.

- `bb access pair [--url <origin>] [--open] [--json]` mints a one-time,
  10-minute code (`XXXXX-XXXXX`); Settings → Devices shows the same code as a
  QR code. `--url` prints `<origin>/pair#code=<code>`; `--open` opens that link
  (default origin `BB_SERVER_URL`) in this computer's browser, which signs it in.
- `bb access login --code <code> [--label <name>]` signs this CLI in to a
  remote `BB_SERVER_URL` with a P-256 key it creates. The key and a one-hour
  access token are stored per origin in `<data dir>/server-credentials.json`
  (mode 0600); every request carries a DPoP proof, tokens renew automatically,
  and a copied token is useless without the key. `bb access logout` revokes it
  and forgets it; `bb access status` shows how the CLI is let in.
- `bb access list [--json]` lists signed-in devices; `bb access revoke <id>`
  signs one out and closes its open connections.

A sign-in made over HTTPS is refused over plain HTTP. After ten wrong codes in
five minutes, further wrong codes are refused for up to five minutes; a correct
code still works. Agents on another
enrolled machine reach the server through the daemon's loopback proxy, which
signs them in with the machine's credential; machine credentials cannot mint
codes or sign devices out.

## Connect to other workspaces

A connection signs this bb in to another bb (a workspace) as you and keeps
one WebSocket open to it. Requests travel over that socket, so the other
workspace never has to reach this one; authority runs only from the bb that
connected to the one it connected to.

Connections are behind the `workspaceConnections` experiment, off by default
(`bb settings experiment workspaceConnections true`, or Settings →
Experiments). Turn it on on both bbs. While it is off, the bb serves none of
the connection OAuth endpoints, pages, `/api/v1/connections` routes or the
connection socket (they answer 403 `workspace_connections_disabled` naming
the experiment), dials none of its connections, and closes the ones open to
it; `bb connection` commands, `--workspace` and `experimental_connections`
fail with the same message. Connections and grants are kept, and turning the
experiment back on serves and dials them again.

A connection signs in as the bb user who approved it there: messages it sends
record that user as their sender. Tokens are bound to the workspace's peer
interface (`urn:bb:workspace:<server ID>:peer`), so they open only the
connection socket and never work as an API credential. The two bbs exchange a
peer interface version when the socket opens; a request the other workspace's
bb is too old for fails with "<workspace> runs bb <version>, which is too old
for this. Update it to bb <release> or later."

- `bb connection add <url> [--name <name>] [--scope <scope>]... [--device]
  [--no-open] [--json]` discovers the workspace's OAuth metadata
  (`/.well-known/oauth-authorization-server`), registers this bb as a client,
  and signs in. Without `--device` it opens a browser on the other
  workspace's approval page (authorization code with PKCE); the browser must
  be signed in there. `--device` prints a code instead: approve it at
  `<url>/oauth/device` in a browser or the bb desktop app signed in to that
  workspace (`bb connection approve <code>` on it prints that link). Scopes are `threads:read` and
  `threads:tell` (default both). The name defaults to the workspace's host
  and port. The URL must be https (bb Connect, Tailscale Serve or your own
  HTTPS address) unless it is this machine's loopback. A bb is identified by
  its server ID, so adding a workspace you are already connected to under
  another URL is refused; after connecting, this bb also learns the other
  workspace's other routes and fails over between them.
- `bb connection list|show <name-or-id> [--json]` shows each connection's
  status (`connected`, `connecting`, `offline` with the last error,
  `revoked` with the reason, or `held`). A dropped socket redials with
  backoff up to 30 s, including after either bb restarts;
  `bb connection reconnect` dials now.
- Connection tokens live in 0600 files under `<data dir>/connections/`, not
  in the database. When the data directory was copied or restored, every
  connection is `held` and nothing dials; resume them at `<url>/oauth/resume`
  in a signed-in browser or the desktop app on the copy you keep using
  (`bb connection resume` prints the link). A server move carries the token
  files, so the moved bb holds its connections the same way until you resume
  them there.
- `bb connection remove <name-or-id>` closes the socket and revokes this
  bb's sign-in on the other workspace.
- On the workspace being connected to: `bb connection incoming [--json]`
  lists the bbs signed in to it, `bb connection revoke <id>` ends one (it
  shows as `revoked` on the caller at once, or when it next dials), and
  `bb connection approve <code>` prints the approval link for a device
  sign-in. Each approval sends a "New workspace connection" notification.
- Approving and resuming need a browser or desktop app session signed in to
  this bb (the desktop app, or a browser signed in with `bb access pair`);
  the local token, the CLI, plugins and agents
  get 403 `signed_in_session_required`. The approval screens
  (`/oauth/consent`, `/oauth/device`, `/oauth/resume`) are part of the bb
  app; a browser that isn't signed in sees the app's sign-in screen first. Verified agents and plugins also cannot start a connection
  (403 `connection_needs_person`).

A connected workspace can call only the routes its scopes cover:
`threads:read` lists threads and projects and reads a thread, its timeline,
events, output, queued messages and environment; `threads:tell` sends
messages. Plugin RPC methods are reachable only when their contract declares
`experimental_connectionScope` (the Git plugin's `workspaceStatus` and
`diff`, and GitHub PR Status's `pullRequests`). Everything else answers 403
`connection_route_forbidden` or `insufficient_scope`. Scopes a bb no longer
knows are dropped when a stored grant is read, never rejected. Use them with
`bb thread list|show|tell --workspace <name>` and
`bb thread interactions list|show --workspace <name>`; `show`, `tell` and
`interactions` also find a thread ID that is not local on a connected
workspace. SDK: `experimental_connections`.

Routes work today over this machine's loopback address, Tailscale Serve
(`bb tailscale`), and HTTPS addresses you serve yourself, such as on a LAN; a
getbb.app link does not yet pass connection sign-in through.

## Move the server

Moving the server is experimental and off by default. Turn on the `serverMove`
experiment in Settings → Experiments or with
`bb settings experiment serverMove true`; until then Settings → Machines hides
Move server here, and `bb server move`, `bb server export`, and deleting an old
server copy from the server are refused with `server_move_experiment_disabled`.

Agents must not move a server, abandon a move, or unlock an old copy without
the user's explicit confirmation in the conversation. Run `--check`, show the
user the checklist, and wait for their confirmation; don't pass `--yes` to skip
the confirmation on their behalf.

A move copies the server's data (database, settings, plugin data, attachments)
to another persistent machine, points every machine and app at it, and keeps the
old computer running as a regular machine. Worktrees, thread storage, and
checkouts stay on the machines that own them.

  bb server move --to <id-or-name>        Stop all work and move the server
    --check                               Print the checklist and stop
    --address <url>                       New server address (direct setups)
    --archive-existing-data               Move bb server data on the target aside
    --yes                                 Skip the confirmation
    --json                                Print the final move status
  bb server move status                   Show the steps, or the last move
  bb server move cancel                   Cancel before the switch starts
    --yes                                 Abandon a move that needs recovery without asking
  bb server export --out <file>           Export a running server
  bb server import <file>                 Install an export on this computer
    --data-dir <dir>                      Target data directory
  bb server unlock                        Let this computer's old copy start again
    --force                               Skip the new-server health check
  bb server allow-connect                 Turn bb connect and bb account on for an imported copy
  bb server delete-old-copy               Delete the old copy a move left here
  bb server install-machine-service       Keep this computer connected after a move

`--check` exits nonzero while a blocker remains. With bb connect, machines and
apps keep the same URL. A direct-address server needs `--address`: the URL every
machine and app will use to reach the new server. Existing bb server data on the
target is archived to `<dir>.before-move-<date>` only with
`--archive-existing-data`; it is never merged. SIGINT stops following while the
move continues. Failure or cancellation before the switch leaves the server
where it was. The SDK equivalents are `sdk.experimental_server.checkMove`,
`startMove`, `moveStatus`, `cancelMove`, and `export`.

`bb server move` exits 0 once moved and 1 when the move fails or is cancelled.
When the target never confirms that it took over, the move waits in
`recovery_required`: the old server stays up and read-only, and bb finishes the
move on its own once the target answers. `bb server move` and
`bb server move status` exit 2 in that state and name the exits:
`bb server move cancel` abandons the move and keeps the server here (it asks
first, since abandoning while the target took over leaves two servers; `--yes`
skips the question), and `bb server unlock` recovers an old copy that stopped.

`bb server export` writes a gzip archive to a 0600 file. The archive is not
encrypted and holds the server's credentials and plugin secrets, so keep it
private. `bb server import` works offline: it refuses a data directory that has
`bb.db` or a running bb and an export made by a newer bb or with the
`serverMove` experiment off. Rerunning an interrupted import rolls it back
first (`--json` reports `rolledBackInterruptedImport: true`). An imported
server starts with bb connect and bb account off so it can't take the original
server's tunnel or account; stop the original server, then run
`bb server allow-connect` to turn them on at the next start.

After a move, bb on the old computer refuses to start the old server and runs as
a regular machine. `bb server delete-old-copy` deletes the server files left
behind and keeps that lock. The desktop app installs the persistent machine
service itself; after a move from `bb-app`, or to retry, run
`bb server install-machine-service` (macOS and Linux; needs Node.js 22.19 or
newer on the PATH). `bb server unlock` is a last resort: everything since the
move is lost on that copy, it refuses while the new server still answers unless
`--force` is passed, and it refuses while the machine service is installed.
`unlock`, `delete-old-copy`, `allow-connect`, and `install-machine-service`
act on `BB_DATA_DIR` or `~/.bb` unless `--data-dir <dir>` is passed.

## Local daemon lifecycle

Reconnect a disconnected machine whose server access or host key was revoked
or became stale, without changing its BB host ID:

  bb machine reconnect <id-or-name>       Print a short-lived reconnect command and wait for reconnection
                                          (refused for a connected machine)
    --json                                Print the command and expiry without waiting

Run the printed command on the affected machine; if it fails, run it again. The
machine re-enrolls with a new host key and server access and restarts its
daemon service. Environments, folders, and thread associations are kept. The
command reuses the data directory the daemon last reported (an explicit
`BB_DATA_DIR` takes precedence) and refuses a directory that does not hold this
machine. The server's own machine cannot be reconnected this way.

`install-machine.sh --start|--stop|--uninstall --host-id <id>` starts, stops, or
removes an owned local installation; optional `--server-url <url>` and
`--data-dir <path>` (or `BB_DATA_DIR`) assert the expected installation, and a
mismatch refuses the operation. Stop and uninstall succeed when no matching
installation exists; start requires one. They refuse the default BB data
directory. `install-machine.sh --adopt --data-dir <path>` installs the service
for a directory that is already enrolled. These are local primitives:
`bb machine remove` asks the server to remove the provider resource, and
`bb machine suspend` invokes provider suspension.

## Enroll a preinstalled machine

`bb machine enroll --bootstrap-file <path>` or `bb machine enroll --bootstrap-env <NAME>` consumes a private enrollment bundle prepared by core. Supply exactly one source. The environment variable is removed from the CLI process after reading it; files remain under the caller's ownership. Neither command prints the bundle or credentials.

The CLI refuses another host or server identity in the selected machine directory. Repeating enrollment with the same persisted identity succeeds, including after the original bundle expired. Machine data defaults to `~/.bb-machines/<server-host>`; `BB_DATA_DIR` can select another isolated machine directory, but enrollment refuses the default `~/.bb` directory unless its `host-id` already names this machine.

The installer accepts `--bootstrap-env <NAME>` and installs a private CLI at `~/.local/bin/bb` without replacing an existing path; non-login transports can use `command -v bb` with `~/.local/bin/bb` as a fallback. On a systemd host whose user bus is unreachable, installation fails before enrolling; containers and machines without systemd as init run a detached daemon. `BB_INSTALL_SKIP_SERVICE=1` leaves a detached daemon that does not start after reboot.

## Existing machines

`bb machine create --provider manual` waits for a private enrollment command,
prints it once with its expiry, and follows the host until the daemon connects.
Run that command on the target machine; it installs bb if needed. The CLI
prints a command for macOS and Linux and a PowerShell command for Windows.
Treat it as a credential. It cannot be renewed and does not survive a server
restart: after it expires, remove the machine and create it again (the app
offers Generate new command). Server access is resolved through the selected
default access provider. `--no-wait` returns the creating host ID.

Scripts should use `bb machine create --provider manual --no-wait --json`
instead of reading the printed text. It waits only until the command is ready,
then prints the machine record with
`enrollment: {command, windowsCommand, expiresAt}`, where `expiresAt` is epoch
milliseconds. It fails if creation ends first, for example when no server
access route works. Run `enrollment.command` on the target and keep `id` to
remove the machine later. Other providers return `enrollment: null`.

On Windows, the command installs under
`%USERPROFILE%\.bb-machines\<server-host>`, starts the daemon at sign-in, and
needs Node.js 22.19 or newer on PATH. Manage it with
`node <machine-dir>\install-machine-windows.mjs --stop|--start|--uninstall --host-id <id>`.

Use `bb machine show <host-id>` to recover progress and
`bb machine remove <host-id>` to cancel and revoke enrollment/access. Stopping
the CLI or closing the dialog only stops following; creation continues.
Manual machines never idle-suspend or automatically retire and do not expose
suspend/resume. Removing one revokes its server access without executing on the
machine. Run the original installer with `--uninstall --host-id <host-id>` on that box, with its
original `BB_DATA_DIR` if explicitly configured, to remove its installation.

## Machine environment

  bb machine env list [--project <id>] [--json]
  bb machine env set NAME [--project <id>] [--note text] [--json]
  bb machine env unset NAME [--project <id>] [--json]

`set` reads the value from stdin, removing one trailing newline; values are
never accepted in argv and never returned by list or set. List masks all values,
includes built-in GitHub health, and for project scope includes inherited
global rows. Set and unset update one variable atomically. SDK:
`system.machineEnvironment()` and `system.replaceMachineEnvironment({ variables })`;
replacement is atomic, so pass every row to retain, using `value: null` for an
unchanged saved secret. Settings → Environment variables (and Project settings →
Advanced settings for one project) edits the same variables; saved secrets can be
replaced but never revealed.

Omit `--project` for global variables. Project overrides follow the project
across machines and worktrees, including the primary host, and override global
values. Empty strings override; unset restores inheritance. User variables
override built-in values on every connected host; agent-provider variables win
over them for agent turns. All values are encrypted at rest.

Changes apply to the next agent turn, new terminals and commands (including git
and gh operations), and repository setup, which receives freshly resolved values
on each run. Existing processes, terminals, and cached provider runtimes keep
their launch environment until recreated. Removing an override restores the
daemon's original value. Runtime output is forwarded as-is, so commands and
providers can print these values.

The server's gh login provides GitHub credentials, Git HTTPS and SSH access,
and commit identity to non-primary hosts. The primary host uses its local Git
authentication unless a user supplies an explicit global or project GH_TOKEN.
The built-in GH_TOKEN row reports logged in, not logged in, or overridden; a
custom GH_TOKEN overrides it. No credentials are installed in images or global
Git config. `bb settings general machineGitCredentialsEnabled false` (the
automatic GH_TOKEN switch in Settings → Environment variables) stops forwarding
the server's gh credentials; `true` enables it again. This does not log the
server out or suppress an explicit custom GH_TOKEN.

Resume interrupted threads after a restart is available in Settings → General (default off). Toggle it with `bb settings general resumeThreadsAfterRestart true` or `false`, or through the SDK’s `system.updateGeneralSettings`. Existing experiment opt-ins are preserved.
