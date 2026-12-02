# The platform

One Node process: sign-up and sign-in (Better Auth on `node:sqlite`), the one workspace, its
members and invitation links, and the shell page. Written in Effect.

## Start it

From `bb-next/`:

```
pnpm install
cd platform
pnpm build                 # the shell's page, into shell/dist
pnpm start                 # http://127.0.0.1:4500
pnpm start --port 20950    # another port
```

Open the address it prints. The first person to sign up owns the workspace; after that, people
join with an invitation link the owner makes.

## Settings

| Setting | How | Default |
|---|---|---|
| Data directory | `BB_NEXT_DATA` | `~/.bb-next` |
| Port | `--port <n>`, else `PORT` | `4500` |
| Address | fixed | `127.0.0.1` |

The data directory holds `platform.sqlite` (people, sessions, the workspace, members,
invitations) and `auth-secret` (signs the session cookie), both made on first start.

## Code

- `src/main.ts` starts it; `src/server.ts` puts the layers together.
- `src/auth.ts` Better Auth; `src/members.ts` the workspace, members and invitations;
  `src/access.ts` the one place that ends everything a member has open.
- `src/routes.ts` every route, and the check that refuses changes from other origins.
- `shell/` the shell's page (React, Vite).
- `test/` HTTP tests and one browser test, all against the real process. `pnpm test` builds the
  shell first.
