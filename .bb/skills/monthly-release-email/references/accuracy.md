# Accuracy

Release notes can be wrong, so confirm each claim in the source at the newest
tag in the range: `git show desktop-v<newest>:<path>`.

- **Labels and paths:** core settings pages in
  `apps/app/src/components/settings/settings-sections.ts`; plugin settings pages
  by `bb.name` in `plugins/*/package.json`; default on or off in
  `apps/server/src/services/plugins/builtin-registry.ts`.
- **"Replace" and "fork" differ.** Only plugins in
  `scripts/forkable-plugins.json` at the tag can be forked on their own (at
  0.48.0, the composer, not Git or GitHub PR Status).
- **Numbers:** read the PR that measured them and note its conditions.
- **Platforms:** rebuild the list each issue from `apps/web/src/landing/site.ts`
  and `apps/app/src/components/settings/MobileAppSection.tsx` at the newest tag
  in the range.
- **Try it and integrations:** confirm at source that every step exists (for
  MCP, the `run` tool's own `thread spawn` example in
  `plugins/mcp/src/mcp-handler.ts`). Don't run prompts or connect real accounts
  to test them; the code is the evidence.
- **Images:** match the real UI at the tag, and name anything shown on that's
  off by default.
- **Published notes:** don't edit release notes as part of this work.
