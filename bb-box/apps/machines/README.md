# Machines

The computers of a bb box workspace, as an app of its own (`app.bb.machines`), which other apps'
backends call to run commands and work with files there. There is one kind of computer: one
running the daemon (`agents/apps/daemon`), reached over the daemon's link. Machines knows
members, apps and computers, and nothing of what an app does with them.

- **The server's own computer** is one of them. As soon as the workspace has an owner (Machines
  follows who joins, so the one who signs up on a fresh server is seen at once), it makes its
  record, owned by the owner, named `server`. At every start it runs the daemon here with a
  one-time token, by the same enrolling path any computer takes, against its own open routes on
  loopback. The daemon keeps its token and log in `server-daemon/` in Machines' data folder; its
  commands run as the user who started bb box, with that user's home. Removed by the owner, it
  is not made again. `BB_MACHINES_SERVER_DAEMON` names another script for it to run with Node
  (a test's, which holds the daemon back).
- **Turned off**, `BB_MACHINES_SERVER_COMPUTER=0` (default 1), for a server where no agent's
  command should run at all: nothing is enrolled for the server's computer and no daemon is
  started; its owner pairs her own computers, as any member. On a server that had it, the
  record is kept (its name, sharing, and the threads that worked there), offline, with `off`
  saying why in words that start with its name; every command, file, job and terminal there is
  refused (`Unavailable`) with those words, and its page row says "Turned off". Its token
  connects nothing and an enroll token made for it enrolls nothing. What a start before left
  running there is stopped as Machines starts: the daemon left over is told to stop everything
  (`SIGUSR2`, each job's log ending "[Stopped when the server stopped.]") and killed after 6 s,
  then any job still running from its record (its daemon killed outright) is stopped by
  Machines, its log ending "[Stopped: this server is set to run no commands on its own
  computer.]". Its folder and the token its daemon kept stay: started again with it on, it is
  the same computer, and the ends of jobs watched there are told then. Its owner may still
  rename, share or remove it. Another value is refused in a sentence, and Machines does not
  start. The platform gives Machines every `BB_MACHINES_...` variable of its environment, in
  the packaged install too.
- **While it starts**, `list` with `settle` (what Agents asks before it decides a thread has no
  computer) is answered once it is online, at most 20 s from the daemon's first start, for a
  caller who sees it: whoever signs up and sends at once has her command run there. After that
  it is answered at once, the computer offline if it is.
- **A person pairs a computer of theirs** by running the line `install` answers there (`curl
  -fsSL <BB_OPEN_URL>/install.sh | sh`). It puts the daemon in this server's own folder on that
  computer, `~/.bb-box/daemon/<host>-<port>/` (`daemonFolderName` from
  `@bb-box/agents-computers/folder`; `BB_BOX_DAEMON_DIR` in its place), where the daemon also keeps
  its config, jobs, log and audit: nothing of Agents' own daemon (`~/.agents`, its unit
  `agents-daemon`) is read or written, and a computer paired with two bb boxes has a folder
  for each. Given a server, the daemon connects to it or to none: a folder paired with another
  is refused in words. `--install-service` writes `bb-box-daemon-<host>-<port>.service`
  (systemd) or `com.bb-box.daemon.<host>-<port>` (launchd). The daemon asks to be paired (`/api/computers/pair/start`),
  prints a code and the page to confirm it on (`<BB_PUBLIC_URL>/a/machines/pair?code=<code>`,
  Machines' own page, or `BB_MACHINES_PAIR_PAGE` in place of `/a/machines/pair`), and waits. A member signed in confirms the code on a page, by her own press
  (`pairing.get`, then `pairing.confirm`, which no app's backend may call for her); the daemon's next poll collects its token,
  once, and it connects. A code lasts ten minutes and works once; a member has at most 20
  computers. Started `--read-only`, it stays read-only whatever anyone says here. Anyone may ask
  to pair, so it is bounded by who connected (the platform's `BB-Remote-Address`, counted by
  `addressKey` from `@bb-box/app-kit/address`): one address has at most 5 computers waiting and
  asks at most 20 times an hour, then is refused with 429 `TooMany` (at 5 waiting, words saying
  that pairing one, cancelling one or ten minutes frees a place; at 20 an hour, "Pair the ones
  waiting, or try again in an hour."); at most 200 wait in all. Cancel on the confirm page
  (`pairing.refuse`, the member's own press like `pairing.confirm`) refuses the code at once:
  it stops counting, and the daemon's next poll hears `refused` and stops. **Behind a proxy on this machine** (`tailscale serve`, nginx), every caller
  is `127.0.0.1`, so the bound is one for everyone, unless the platform runs with
  `BB_BOX_TRUST_PROXY=1`.
- **Another computer is enrolled** with a token from `enroll`: `node daemon.cjs <server> --enroll
  <token>` there, where `<server>` is what `enroll` answers (`BB_OPEN_URL`) and the daemon is at
  `<server>/daemon.js`. The token works once, within an hour. Asked by a member, the computer is
  theirs; asked by an app as itself, it is that app's. No person confirms anything: this is for
  an app that starts the daemon itself (and for the server's own computer).
- **Who.** A member sees and uses their own computers, those shared with everyone or with them by
  name (`share`), and those of the app asking. An app as itself sees its own. Commands, files and jobs are for an app's
  backend acting for a member it names (`via: app`): a page's call to them is refused, and an
  app as itself may only stop and remove jobs on its own. Renaming, sharing, making read-only,
  `daemon.update` and removing are for the member the computer belongs to; on an app's own
  computer, for that app's backend as itself alone (a page never carries its app's ownership,
  and a member the app acts for may use the computer but not change or give it away). The
  workspace's owner may also remove a member's computer that is shared with her. A member has
  at most 20 computers, paired or enrolled; a member's wrong pairing codes are five a minute. **Sharing a computer lets whoever it is shared with run commands there,
  through the apps they use, as the user its daemon runs as**: each computer's `sharing` says so
  in words for a page, and the operations' descriptions say it. On the server's computer that is
  the user who started bb box, which can read everything bb box keeps: nothing shares it by
  default. `daemon.update` tells a computer's daemon to update itself now.
- **A page** (Machines' own, or any app's, as the member signed in) manages the member's
  computers itself: `list`, `get`, `enroll`, `update` (rename, share with everyone,
  read-only), `share`, `daemon.update`, `delete` (hers, and as the workspace's owner one shared
  with her), `install`, `pairing.get` and `pairing.confirm`. Commands, files, jobs and
  terminals are refused to a page, as is changing an app's own computer. The topic
  `computers`, keyed by the member and followed by her alone, says `changed` (named, shared,
  read-only, its daemon, online or offline) or `removed` (removed, or no longer hers to see)
  of a computer she may see, for a page to read it again; an app's own computer is told to
  nobody.
- **Read-only** (its record, or the daemon started with `--read-only`, paired or enrolled, which
  is then read-only on record too) refuses everything that starts work or changes a file:
  commands, jobs started or removed, terminals opened or typed into, writes, folders made,
  removed or renamed. It allows reading, and what only stops or looks: stopping a job,
  following, checking and watching one, cancelling a run, closing, releasing, resizing and
  reading a terminal, and `daemon.update`.
- **Runs** (`exec.*`): a command as one call, by the caller's own id, followed and cancelled by
  it; kept in memory, so `Lost` after Machines starts again. **Jobs** (`jobs.*`): kept by the
  daemon in a folder of the scope's (`<its folder>/jobs/<sha256(app NUL key), 32 digits>`, its
  folder's `jobs` said in its hello as `jobsDir` and listed as each computer's `jobsDir`), so
  they outlive a restart of either; the same (scope, id) is never started twice: a start that
  could not reach the daemon (offline) is refused and not written down, and a job that runs is
  not removed (stop it first). `jobs.watch`
  asks to be told when jobs end: the topic `jobs`, keyed by the app that watched, says `ended`
  (followed by that app's backend alone, as itself); Machines keeps what is watched and asks the
  daemon again each time it connects, so a word sent while Machines was down still comes.
  **Terminals** (`terminals.*`): a pty per (scope, id) on the daemon, base64 both ways, a read
  waiting up to 20 s; read-only refuses opening and typing. **Whose**: a run, a job, a
  terminal and a file handle are the member's they were started for. Another member naming the
  same one, through the same app, gets what an unknown one gets (a job `lost`, a run `Lost`, no
  terminals, no handle), and a start of a job id in use is refused. An app as itself keeps
  what it has: it stops and removes any job on its own computers. **Files**
  (`files.*`): up to 1 MiB in one call, up to 25 MB as one snapshot read in chunks or one write
  staged in parts.
- **A member removed** loses their computers (each is forgotten and its daemon told, which forgets
  its token) and what was shared with them by name.
- **Ending access ends the work.** What a member started through Machines on a computer (runs,
  jobs, terminals) is stopped when she can no longer use it, and a call about it says why:
  - removed: its daemon is told, stops everything it runs, forgets its token and exits ("This
    computer was removed."); one removed while away does the same once the server has refused
    its token for ten minutes;
  - unshared, or her share by name taken away: her work there is stopped ("<name> is no longer
    shared with you.");
  - she is removed from the workspace: her work on computers not hers is stopped;
  - made read-only: everyone's work there is stopped, each job's log ending "[Stopped: <name>
    was made read-only.]".
    A stop is written down (`stop` in the store) before it is done. Where the daemon is
    connected it is done at once; where it is away, when it next connects, before anything else
    is asked of the computer (at most 20 s), and the removals' cursor moves only once each stop
    is written down.
- **What outlives what.** Jobs are the daemon's, kept by their folders: they outlive a restart
  of Machines and of the daemon. Commands and terminals are for the start of Machines that
  asked for them: Machines tells each daemon which start it is as it connects (`host`), and a
  daemon told of another start ends the commands and terminals it ran for the one before. A
  daemon that is stopped (`SIGTERM`, `SIGINT`, `SIGHUP`), or whose supervisor is gone (killed
  outright), ends its commands and terminals and exits; its jobs carry on. **A stop of
  Machines (and so of bb box) leaves nothing of the server's computer running**: its daemon is
  a process group of its own, which Machines tells to stop everything, jobs included (each
  job's log ends "[Stopped when the server stopped.]", its end written down and told to the app
  that watched it at the next start), waits at most 5 s, then ends (`SIGTERM`, then `SIGKILL`
  2 s later); `stopSeconds` is 10 for that. Machines killed outright ends the server daemon it
  left at its next start, by its process id (its jobs carry on). Another computer's daemon is
  its owner's and carries on through any of this.
- **Agents** (`apps/agents/src/machines.ts`) gives a thread a computer of its starter's: their
  own first, oldest first (for the owner, the server's computer), else one shared with them,
  else none; never the server's computer while it is turned off. Only a thread's creator makes it act, so each call is for them; a member who
  reads someone else's thread does not reach its computer (its terminal, files and repository
  are refused in words), shared with her or not: sharing is for threads of her own.

**Whoever hosts a server**: the owner's threads in Agents run real commands on the server's
computer, as the user the server runs as, with that user's home, and can read and change
whatever that user can, bb box's own data folder included; start bb box as a user of its own
where that is too much, or with `BB_MACHINES_SERVER_COMPUTER=0` where nothing should run there. A member has no computer until one is shared with her or she pairs her
own, and until then her threads have no machine. Agents has no shell and no sandboxes of its
own: every computer a thread works on is one here.

Machines follows the daemon protocol (`@bb-box/agents-protocol`), and uses its host side, `LinkCore`
(`@bb-box/agents-computers/link`). **A daemon cannot hurt Machines**: every frame is decoded against
the protocol (`decodeDaemonFrame`) before it touches anything; one that does not fit is dropped,
the first of a connection's logged with the computer's id, and a connection that sends 20 is
closed (1008). A handler's failure is caught and logged, and the link carries on. Only a
computer's current connection speaks for it: one replaced by a newer connection is not heard
from that moment, `hello` included, and is cut a second later.

## Files

- `src/api.ts`: the API, plain app-kit; `api.json` is made from it by `pnpm build`.
- `src/main.ts`: the layers, `serve`, and the removals.
- `src/store.ts`: `machines.sqlite` (tokens only as hashes; what is shared, paired and watched).
- `src/links.ts`: the open routes (`/api/computers/enroll`, `/api/computers/pair/start`,
  `/api/computers/pair/poll`, `/api/computers/connect`, `/api/daemon-version`, `/daemon.js`,
  `/install.sh`) and one link per computer.
- `src/server-computer.ts`: the server's own computer, enrolled at start, and waited for while it starts.
- `src/operations.ts`: every operation, and who may do what.
- `src/work.ts`: whose each run, terminal and job is, and how it is stopped when access ends.
- `src/told.ts`: the topic `computers`, told to whoever may see a computer.
- `src/frontend.tsx`, `src/page/`, `index.html`, `icon.svg`: Machines' page in the shell's frame
  (`@bb-box/ui`), called as the member: Computers (`/`: the member's own computers, those shared
  with them, the install line and a code typed by hand) and the pairing page (`/pair?code=`,
  which pairs only when the person presses Confirm). `pnpm build` (or `pnpm build:page`) makes
  `dist/`. The list follows the topic `computers` (`src/told.ts`), on the member's own key: it
  is read again when one of hers changes, when events were missed, and when the frame has the
  focus back.

## Tests

`pnpm test` here starts a real platform with Machines and the prober fixture
(`test/fixtures/prober`, an app that calls Machines from its backend, served again as `other`):
the server's computer enrolled and worked on; a page refused; a member refused until it is
shared; read-only; a second computer enrolled by token and worked on the same way, followed
after Machines is killed and started again, then removed; an app's own computer refused to
another app; a value split across two polls masked by Agents' masker; what a call costs,
printed; what a daemon, a page or a member cannot do (frames that do not fit, a replaced
connection, an app's own computer, a staged write, the limits); and ending access (whose work
is whose, a computer removed, unshared, made read-only, a member removed while its daemon is
away, Machines stopping, a daemon killed outright, a job id, a daemon enrolled `--read-only`),
each watched in `/proc`; the topic `computers`; what a page manages itself; and the server's
computer turned off (`test/server-off.test.ts`: none made on a fresh server, a value refused,
the record kept and refused in words, a daemon and a job left running stopped, and the same
computer back once it is on). Agents on a computer here is `apps/agents/test/machines-app.test.ts`; a computer a
member pairs by its code, shares, makes read-only and loses with her membership, through Do
Code's catalog, is `apps/agents/test/computers.test.ts`; a thread's terminal, worktree diff and
files, a command's end said on the topic, and a daemon followed again after Machines restarts,
is `apps/agents/test/panels.test.ts`; Agents with the server's computer turned off is
`apps/agents/test/server-off.test.ts`. Its `pnpm build`
builds the daemon it serves and runs.

`test/page.test.ts` is Machines' page in Chromium, as a person sees it: its layout in a narrow
window and its words. `node test/screenshots.ts <folder>` (after `pnpm build`, with
`BB_BOX_TEST_PORT`) takes pictures of it for a person to look at: Ada's list, Bea's empty one,
the Share dialog and the pairing page, wide, 390 px and on a phone, light and dark.
