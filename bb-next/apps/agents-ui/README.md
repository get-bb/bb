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
Open **New thread** and send a message. The empty model key selects the echo model. Start with a
fresh data directory; the old Agents store schema is not migrated. Stop the
platform with Ctrl-C and remove the temporary data directory when finished.

```sh
BB_NEXT_TEST_PORT=20500 pnpm --filter @bb-next/agents-ui test
```

The browser tests need the built workspace and the platform's Chromium, Firefox and WebKit
setup (`platform/test/browsers.ts`). Set `BB_NEXT_UI_SHOTS=1` to also capture screenshots in `/tmp`.
Use `BB_NEXT_UI_FOLLOWUP_SHOTS=1` to capture the failed reply and lost-answer cases instead.
Set `BB_NEXT_UI_PLATFORM_SHOTS=1` to capture wide and phone views in light and dark, and the reconnecting state.
