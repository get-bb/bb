# Grok Bot for bb

An experimental, built-in provider that syncs Grok Bot conversations to bb
threads. Not a SpaceXAI or Cursor product. Grok Bot has no public API: this
uses the private one its desktop app talks to, so it can stop working at any
time. It doesn't need the desktop app, and never reads its files or sign-in.

## Try it

1. Turn on **Settings → Experiments → Grok Bot** (on for early adopters).
2. In **Settings → Plugins → Grok Bot**, choose **Sign in**. Approve on
   cursor.com with your Grok Bot account, and check that the code matches.
3. Choose **Add to threads** next to a bot. bb creates a personal thread and
   imports the conversation. This posts nothing. Group rooms aren't listed.
4. Archive the thread to pause sync, restore it to resume. Deleting it leaves
   the conversation in Grok Bot untouched.

Add as many bots as you like. Each has its own thread, name and color, and they
sync and reply independently.

The `bb grok-bot` command does the same. See [the skill](skills/grok-bot/SKILL.md).

## Let bots use bb

**Settings → Plugins → Grok Bot → Connect to bb** turns on bb connect and the
MCP server, adds bb to your Grok Bot connectors and opens the approval page on
your bb account. Sign in to your bb account first.

- Approving gives Grok Bot full control of bb, including terminals on all its
  machines. It covers every bot on the account: Grok Bot limits a connector to
  one bot only for bots shared with a team.
- When bb adds the connector, it sets its tools to **Always allow**, so bots use
  bb without asking you each time. Bots read web pages and messages from other
  people, which can try to trick them into running commands. To be asked first,
  change the permissions of the bb connector in Grok Bot.
- **Remove access** deletes the connector. Do this before you disconnect Grok
  Bot, which doesn't remove it. `bb mcp clients` and `bb mcp revoke <grant-id>`
  end the approval on bb's side. bb connect and the MCP server stay on.

## How it works

- The bb server calls `aiserver.v1.GrokBotService` on `api2.cursor.sh` with
  Connect JSON. Transcript rows carry an increasing update number, so bb asks
  only for rows that changed. One live stream covers all linked bots, and a
  read once a minute covers for it when it drops.
- bb gives each message a stable ID. The transcript returns it, so messages
  sent from bb aren't imported twice, and a retry can't post one twice.
- Replies, images, files, reactions and plain multiple-choice questions show in
  the thread. While a bot works, bb shows the status line it wrote, such as
  "Creating a game". Tool calls and messages between bots are left out.
- When a bot asks to run a command or use a tool, the thread shows the whole
  request with **Allow once** and **Don't allow**. Only the owner can answer.
  "Always allow" stays in Grok Bot.
- Purchases, bookings, calls, forms and secret requests must be answered in
  Grok Bot. bb shows a note instead.
- Files are fetched on demand, up to 20 MiB, for people who can see the thread.
  Signed URLs and file paths stay on the server. Some older files exist only on
  the bot's computer, which bb can't reach. bb says to open those in Grok Bot.

## Look

Your messages are tinted with the theme's `--timeline-accent`. Replies use its soft
grey, `--surface-recessed-solid`, and join up when several arrive in a row.
These parts come from the built-in [Agent Chat](../agent-chat/README.md) plugin,
which Grok Bot needs.

## Characters

Each bot appears as its Grok Bot character, in its own shape and color. The one
in the thread header blinks, moves more while the bot works, looks at your
pointer and hops when clicked. It keeps still when the system asks for reduced
motion. The drawings in `src/shapes.ts` are bb's own, made to
resemble the app's. A bot with a custom picture shows its shape instead.

## Limits and privacy

- The sign-in is kept in the plugin's server data directory, unencrypted (0600
  on POSIX). It can use the whole account. Disconnect deletes it but doesn't
  revoke it: do that in your cursor.com account.
- No file uploads, voice calls, token streaming or editing. Stop in bb can't
  stop a bot that is already working.
- Editors of a shared thread send as the owner and can ask the bot to use its
  connected tools. Only the owner can sign in, list or link bots.

## Verify

`pnpm exec turbo run typecheck test prepare:bundled --filter=bb-plugin-bb--grok-bot`

`pnpm exec turbo run test --filter=@bb/server -- test/providers/grok-bot.test.ts`

Tests run offline against a simulated backend.
