# Agents UI

A frontend-only app. It uses `app.bb.agents` through `@bb-next/app-kit/frontend`; it has no
server, database or browser storage. Run it inside the platform shell, not on a Vite dev server.

From the `bb-next/` workspace with Node 24 and pnpm 11:

```sh
pnpm install --frozen-lockfile
pnpm build
BB_NEXT_DATA="$(mktemp -d)" ANTHROPIC_API_KEY= pnpm --filter @bb-next/platform start --port 20560
```

Open the setup link printed by the platform, create the owner account, and select **Agents**.
Open **New thread** and send a message. The empty model key selects the echo model. Stop the
platform with Ctrl-C and remove the temporary data directory when finished.

```sh
BB_NEXT_TEST_PORT=20500 pnpm --filter @bb-next/agents-ui test
```

The browser tests need the built workspace and the platform's Chromium, Firefox and WebKit
setup (`platform/test/browsers.ts`). Set `BB_NEXT_UI_SHOTS=1` to also capture screenshots in `/tmp`.
