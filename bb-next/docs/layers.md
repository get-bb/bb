# bb next: the core layers

Two pictures of the design in `design.md`: the layers of one workspace, and what it looks like
with your workspace and a team's.

## 1. The layers

Every workspace is the same five layers. A call goes down: the shell frames a frontend, the frontend
calls an API, the platform checks it and hands it to a backend, and the Agents backend reaches
runners.

```mermaid
flowchart TB
  subgraph L5["Shell: what you open"]
    SH["Desktop, web or phone<br/>your workspaces and their apps"]
  end

  subgraph L4["Frontends: optional, one per app"]
    F1["Agent UI"]
    F2["Docs editor"]
    F3["A different agent UI<br/>someone else's app"]
  end

  subgraph L3["Platform: the same in every workspace"]
    P1["Access<br/>members, roles, grants"]
    P2["API router<br/>checks permission, routes by workspace and app,<br/>carries follows and streams"]
    P3["App host<br/>runs backends, serves frontends"]
    P4["Connections<br/>other workspaces you have joined"]
  end

  subgraph L2["App backends: installed in a workspace, each with a public and a private API"]
    B1["Agents, built in<br/>kinds, threads, standing agents, runner hub"]
    B2["Docs"]
    B3["GitHub<br/>no frontend"]
  end

  subgraph L1["Runners: machines enrolled in the workspace"]
    R1["Your laptop"]
    R2["A cloud sandbox"]
  end

  SH -->|"frames"| F1
  SH --> F2
  SH --> F3
  F1 -->|"public API, or private from the same install"| P2
  F2 --> P2
  F3 -->|"public API only"| P2
  P2 --> B1
  P2 --> B2
  P2 --> B3
  B1 -->|"commands and files"| R1
  B1 --> R2
```

Not drawn, to keep it readable: the Agents backend calls other apps' public APIs as tools, back
through the API router, as the member steering the thread.

## 2. What it looks like

You run your personal workspace and connect Team A once. A teammate opens Team A's address in a
browser.

A workspace and a server are the same thing here: one server runs one workspace, so there is one
word. The API still names the workspace in every call, so that one program could host several
later without changing anything for apps.

```mermaid
flowchart LR
  YOU["You<br/>desktop or phone"]
  MATE["A teammate<br/>browser, nothing installed"]

  subgraph YS["Your personal workspace"]
    direction TB
    YSH["Shell<br/>and your connections"]
    YUI["Agent UI frontend"]
    PA["Agents backend"]
  end

  subgraph TS["Team A workspace"]
    direction TB
    TSH["Shell"]
    TUI["Agent UI frontend"]
    TA["Agents backend"]
    TD["Docs backend"]
  end

  RP["Your laptop<br/>runner in Personal"]
  RT1["Your laptop<br/>runner in Team A"]
  RT2["Cloud sandbox<br/>runner in Team A"]

  YOU --> YSH
  YSH --> YUI
  YUI -->|"public agents API"| PA
  YUI -->|"public agents API, as you"| TA
  MATE --> TSH
  TSH --> TUI
  TUI -->|"public and private APIs"| TA
  TA -->|"public docs API, as a tool"| TD
  PA --- RP
  TA --- RT1
  TA --- RT2
```

Your agent UI shows one thread list across both workspaces and asks, for a new agent, which
workspace it lives in and then which runner. The teammate sees Team A only.
