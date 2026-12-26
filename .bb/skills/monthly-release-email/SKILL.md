---
name: monthly-release-email
description: 'Builds bb''s monthly "What''s new in bb" email from a month of releases: copy, graphics, accuracy checks, and the Resend broadcast. Use for "the monthly email" or "the November email", or to review, check, or send one in Resend.'
---

# Monthly release email

One email a month to everyone on the list: current bb users plus people who
signed up for Terragon. It shows what's new in bb so people come back to it.

The tools live in `scripts/monthly-email/`. Run commands from the repository
root.

- **Resend is the master copy.** The repo holds the process and tools, never an
  issue's copy or graphics. The first build of the send HTML and the broadcast
  comes from the issue spec; after that, edits happen in the Resend draft (step
  7).
- **Working files** go in `scripts/monthly-email/issues/` (gitignored): the
  issue spec `issues/<yyyy-mm>.json`, and `issues/<yyyy-mm>/` with the logo, the
  final PNGs, `hosted.json` (their Resend URLs) and `design/` (graphic sources
  and captures).

`release-themes` writes the themes and items, and owns the voice and bb's UI
terms. This skill owns the template, subject, preview, opening, graphics,
verification, Resend and the shareable screenshot.

## Before you start

- **Resend.** A login to the Resend team that sends from mail.getbb.app, with
  access to broadcasts and contacts. Ask an admin of that team to invite you.
- **Your tools.** Ask the user what they use to work with Resend and to drive a
  browser, and check their setup before starting.
- **Analytics.** Access to getbb.app's PostHog project, to confirm test links
  arrive with their UTM tags.
- **The reviewer** is whoever owns that month's email. They approve the copy and
  graphics, name the test recipients and the contact lists to send to, and give
  the go-ahead to schedule.

## Steps

1. **Range.** `git fetch -q origin`, then take every release dated in the month
   from `changelog-metadata.ts` on origin/main. Tags without a changelog section
   have nothing to cover; a later release's notes may say they cover them.
2. **Themes.** Run `release-themes` for the range. Then apply the content rules
   in [references/copy.md](references/copy.md). Record what was left out as
   `left_out`, and pull in strong user-facing items rather than repeat a point.
3. **Copy.** Write `issues/<yyyy-mm>.json` with the fields and template slots in
   [references/copy.md](references/copy.md), and copy `apps/app/public/icon-192.png`
   to `issues/<yyyy-mm>/bb-logo.png`. The logo is hosted with the graphics.
4. **Graphics.** One or two per theme, made as in
   [references/graphics.md](references/graphics.md).
5. **Verify.** Check every claim and every image against the source at the
   newest tag in the range, as in
   [references/accuracy.md](references/accuracy.md). This is the accuracy pass
   `release-themes` describes; run it once, on the final copy. Fix or cut
   anything not confirmed, and raise anything only the reviewer can settle.
6. **Build it in Resend** as in [references/resend.md](references/resend.md).
   The reviewer reviews the real email there. For your own checks first, write a
   local preview with local images:

   ```sh
   node scripts/monthly-email/render-email.mjs scripts/monthly-email/issues/<yyyy-mm>.json
   ```

   It refuses a spec whose `ym` or `month` doesn't match its file name, a
   subject over 70 characters or a preview line over 90 (most email clients cut
   longer ones), and HTML over 80 KB, because Gmail clips emails near 102 KB and
   hides the rest. It warns above 60 KB.

7. **Review rounds.** Share the draft's Resend link and ask for review. The
   reviewer edits the draft in Resend, and copy edits from a review round go
   straight into the draft too. After each round, carry the edits into the JSON,
   re-render the send HTML (Resend reference, step 2), and run the check in its
   "Check the build" until all twelve lines are ok. It shows one difference at a
   time; any difference left is either an unintended change or an edit not yet
   in the JSON. Rebuild only for changes the editor can't make, such as new
   graphics or layout: apply the change, re-verify changed claims, rebuild the
   draft (re-uploading only changed images), and delete the previous draft once
   the new one passes the check.
8. **Screenshot for sharing**, if asked, as in the Resend reference.
9. **Test emails, then send**, only when the reviewer says, as in the Resend
   reference's "Sending".
