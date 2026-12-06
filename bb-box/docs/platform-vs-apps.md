# bb box: what the platform owns and what apps own

Goes with `design.md` and `layers.md`.

## The split

The platform owns what has to be the same for every app, or what no app can be trusted to decide
for itself. Apps own everything that makes a product.

| The platform owns                                                                                                                                                                                                                         | Apps own                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Who you are:** members, sign-in, roles, groups                                                                                                                                                                                          | **The product's data:** threads, notes, an assistant's memory, saved layouts                          |
| **What you may do:** grants per app, the audit log                                                                                                                                                                                        | What a permission means inside the app                                                                |
| **Running apps:** install, the backend process, serving the frontend, storage and backup for each app, logs                                                                                                                               | The backend's code and how it stores things                                                           |
| **The API catalog and router:** every app's declared API, the permission check before a call reaches an app, routing by workspace and app, follows and streams, calls between apps                                                        | The operations themselves, public and private                                                         |
| **The shell and your connections** to other workspaces                                                                                                                                                                                    | Frontends                                                                                             |
| Nothing of machines: enrolling a machine, pairing it and who owns it are the Machines app's (the owner's decision of 2026-12-03); the platform gives it what any app has, open routes for its daemons and calls from other apps' backends | Machines (an app): enrolling and pairing machines, who owns each, and everything a runner does on one |

**Open routes and other sites.** An open route serves anyone, never with the member's cookie.
One a manifest marks `crossOrigin` can also be read by any page in a member's browser, of any
site, and that reaches a server even where only members' networks (a tailnet) can: from such a
server's point of view, the open route of such an app is on the internet. What it answers on
the strength of the request alone (a signed link) is the app's to decide, and the platform
cannot check it (protocol page 3, "A route a page may read").

A test for any feature: would Notes still work, unchanged, if this were removed? If yes, it is
not platform. By that test threads, kinds, the inbox of agents' questions, the runner hub, and
model and git logins are all owned by the Coding app, in bb box as in the example below.
This is a sketch of how a coding app could fit. bb box ships Machines, not a coding app.

## An example workspace with six apps

Coding, Assistant, Notes, Dashboard, Slack and a Linear board.

### Who owns what

```mermaid
flowchart TB
  SHELL["Shell (platform)<br/>rail: Coding, Assistant, Notes, Linear board, Dashboard"]

  subgraph APPSPACE["App space: what is installed in this workspace"]
    AG["<b>Coding</b><br/>Frontend: thread list, thread view<br/>Backend: kinds, threads, standing agents,<br/>inbox, runner hub, model and git logins"]
    DC["<b>Assistant</b><br/>Frontend: one main chat<br/>Backend: assistant kinds, memory, schedules"]
    NO["<b>Notes</b><br/>Frontend: editor<br/>Backend: notes and their history"]
    LI["<b>Linear board</b><br/>Frontend: the board<br/>Backend: issues kept in step with Linear"]
    SL["<b>Slack</b><br/>No frontend<br/>Backend: channels, messages in and out"]
    DA["<b>Dashboard</b><br/>Frontend: charts and lists<br/>Backend: saved layouts only"]
  end

  subgraph PLAT["Platform: every call to an app passes through it"]
    ACC["Access<br/>members, sign-in, roles,<br/>grants, audit"]
    ROUTER["API router<br/>each app's declared API, permission check,<br/>follows and streams, hooks from outside"]
    HOST["App host<br/>install, run, serve, each app's<br/>storage, secrets and backup"]
    CONN["Connections<br/>other workspaces you have joined"]
  end

  RUN["Runners<br/>your laptop, a cloud sandbox"]
  XSL["Slack, the service"]
  XLI["Linear, the service"]

  SHELL -->|"frames the five frontends"| APPSPACE
  DC ~~~ ACC
  NO ~~~ ROUTER
  LI ~~~ HOST
  DA ~~~ CONN
  AG --- RUN
  SL <-->|"events in through a hook, messages out"| XSL
  LI <-->|"webhooks in, API out"| XLI
```

### Who calls whom

Every arrow is one app calling another app's public API, checked by the router.

```mermaid
flowchart LR
  DC["Assistant"]
  AG["Coding"]
  SL["Slack"]
  NO["Notes"]
  LI["Linear board"]
  DA["Dashboard"]

  DC -->|"runs its standing agent"| AG
  DC -->|"hears mentions, replies"| SL
  AG -. "tool" .-> NO
  AG -. "tool" .-> LI
  AG -. "tool" .-> SL
  DA -->|"what is running"| AG
  DA -->|"recent notes"| NO
  DA -->|"open issues"| LI
  DA -->|"what is scheduled"| DC
```

Dotted arrows are an agent using an app as a tool, with the permissions of the member steering
the thread. Solid arrows are an app's own backend calling as the person looking, or as itself.

### Each app, by what it has

| App              | Its own data                                            | Public API (others may call)                                                       | Private API (its own frontend only) | Calls                                  |
| ---------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------- |
| **Coding**       | Threads, kinds, standing agents, runners in use, logins | Start and follow threads, define kinds, list and answer the inbox, run on a runner | Almost none                         | Every other app's public API, as tools |
| **Assistant**    | The assistant's memory, profile, schedules              | What is scheduled, send the assistant a message                                    | Settings, memory editor             | Coding and Slack                       |
| **Notes**        | Notes and their history                                 | List, read, write and follow notes                                                 | Editor state such as cursors        | Nothing                                |
| **Linear board** | A copy of the issues, which member is which Linear user | List, create, move and follow issues                                               | Board layout                        | Linear, the service                    |
| **Slack**        | Which member is which Slack user, channel list          | Send a message, follow mentions                                                    | None: it has no frontend            | Slack, the service                     |
| **Dashboard**    | Saved layouts                                           | None                                                                               | Layouts                             | Coding, Notes, Linear board, Assistant |

### What the example shows

- **Notes and the Linear board know nothing about agents**, yet an agent can write a note or move
  an issue, because Coding offers every public API to its agents as tools.
- **Assistant has no agent loop and no Slack code of its own.** It is kinds, memory and
  schedules on top of Coding, and it speaks through the Slack app.
- **Slack is installed once and used by everyone:** Assistant, any agent, and any app added
  later.
- **Dashboard is the "radically different frontend" case.** It owns almost no data and reads four
  other apps, so each person sees only what they may see.
- **Remove Coding and Notes still works.** Remove Slack and Assistant loses its voice there,
  agents lose a tool, and nothing else breaks.

### Two things Slack and Linear add to the platform

- **Hooks:** a third kind of route, beside public and private. Slack and Linear call in from
  outside with no member signed in, so the app declares a hook, the router passes it straight
  through, and the app checks the sender's signature itself.
- **Secrets per app:** the Slack bot token and the Linear key are set by an admin and handed to
  that app's backend only (box's `env set`). Which member is which Slack or Linear user is the
  app's own data.

When a Slack message arrives from someone, the Slack app is the caller (`app:slack`), acting for
the member it matched that Slack user to, or for nobody if there is no match.
