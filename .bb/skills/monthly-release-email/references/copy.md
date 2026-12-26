# Copy: issue JSON, template slots, and content rules

## Issue JSON

| Field                                      | Used for                                                                                                                                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `month` ("October 2026"), `ym` ("2026_10") | Header, draft name, UTM campaign `monthly_releases_<ym>`                                                                                                                                                                                                     |
| `from`, `reply_to`                         | Resend header fields (checked by `check-resend.mjs`)                                                                                                                                                                                                         |
| `subject`, `preview`, `opening`            | Inbox lines and the opening paragraph                                                                                                                                                                                                                        |
| `themes[]`                                 | `title`; `image {src, alt}` or `images [{src, alt}, …]`, where `src` is the PNG's file name in `issues/<yyyy-mm>/`; `items [{title, body, versions}]`; optional `try {label, prompt}`; optional `direction` (the VISION principle it advances, not rendered) |
| `cta`                                      | `text` (button), `download_prefix`, `download_text`                                                                                                                                                                                                          |
| `address`                                  | Footer                                                                                                                                                                                                                                                       |
| `left_out`                                 | `[{title, version, reason}]`, not rendered                                                                                                                                                                                                                   |

Item `body` is inserted as HTML so it can hold `<code>` and `<a href>` (links
get the link style automatically); escape any literal `<` or `&`. `versions` is
the text shown ("0.47.0, 0.48.0"); the renderer links each version to its
release-notes section. `try.label` is sentence case ("Try it in bb"); CSS
uppercases it. A theme with no honest graphic may go without one; say so to the
reviewer. Fixed strings live in `render-email.mjs`: the "What's new in bb"
title, the footer sentence and the UTM pattern.

## Template slots

| Slot         | Rule                                                                                                                                                                                                                                        | October 2026                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| From         | `bb <updates@mail.getbb.app>`, reply-to `support@terragonlabs.com`                                                                                                                                                                          |                                                                                                                                                                                                                   |
| Subject      | `New in bb in {Month}: {a theme} and {another theme}`, in short plain words; the month makes it easy to spot. Pick the two most readers care about. 70 characters or fewer, since most email clients cut longer subjects. No "MCP" or "ACP" | New in bb in October: more ways to customize and a faster app                                                                                                                                                     |
| Preview line | `Plus: {a third theme as what you can now do}.`, 90 characters or fewer, since most mobile email clients show 40–90, no status words. Set in Resend's Preview text field                                                                    | Plus: ChatGPT and Claude can now start agents in bb.                                                                                                                                                              |
| Title        | `What's new in bb`, with the logo and month above                                                                                                                                                                                           |                                                                                                                                                                                                                   |
| Opening      | No lead-in; the subject and title already say which month. One or two natural sentences grouping related themes, not one clause per theme                                                                                                   | bb is now more customizable, and faster when running a lot of agents. You can also start bb agents from other AI apps like ChatGPT or Claude, add any ACP agent as a provider, and run bb on Windows and Android. |
| Themes       | As many as the month supports: a title saying what you can now do, 2–3 items, one or two images                                                                                                                                             |                                                                                                                                                                                                                   |
| Try it       | Optional, at the end of a theme                                                                                                                                                                                                             |                                                                                                                                                                                                                   |
| CTA          | Centered button `Read the full release notes`, with no sign-off line above it, to getbb.app/changelog, then a small `New to bb? Download it` (to the getbb.app homepage, since `/download` alone is a 404)                                  |                                                                                                                                                                                                                   |
| Footer       | Why you're getting this, Unsubscribe (`{{{RESEND_UNSUBSCRIBE_URL}}}`), and the postal address                                                                                                                                               |                                                                                                                                                                                                                   |

## Content rules

Apply `release-themes`' "Voice" and "Checks before writing", plus these rules
for the email:

- **Audience.** One version for everyone, about what's new. No win-back wording
  and no versions per segment.
- **Structure.** Group by theme, never by release, and never add a catch-all
  list.
- **Item titles end with a period** ("Use bb from any terminal.", "Add any ACP
  agent in one step."); theme titles don't.
- **Order items as a narrative:** the core value, then what it means, then the
  detail.
- **Say "built into bb core"**, not just "built into bb".
- **Reviewer rewrites** apply everywhere: search the JSON and the designs for
  the old phrase.
- **Numbers.** State a multiple once, in the graphic's title. If the notes say
  "faster" with no number, look in the PRs. If there's still none, measure it
  (see the graphics reference) or describe the change without a number. Never
  present a "before" level as a reduction: a PR that reports 80–90% CPU before,
  with no "after", doesn't mean "80–90% less".
- **Try it prompts** work with default settings, or after the setup line the
  item already gives; a prompt that depends on anything else fails for most
  readers. Layout: a small grey uppercase label naming where to try it, then a
  standalone centered composer-style box with a send button.
- **Links.** Every version links to its release-notes section (the renderer does
  this). Link inline anything a reader would want to get, since the release
  notes don't carry download links: a desktop platform to
  `https://getbb.app/download/<macos|windows|linux>?placement=direct` plus UTM
  parameters, and the Android APK to
  `https://github.com/get-bb/bb/releases/download/android-testing/bb-android.apk`.
- **No "Open bb" button**: the desktop app registers no URL scheme.
