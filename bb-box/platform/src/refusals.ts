/**
 * The sentences a person is refused with at sign-up and sign-in, by a short code. The platform
 * and the shell both read them from here: a sign-in through GitHub ends on a redirect, which
 * carries only the code (`?github=<code>`), and the shell shows the sentence for it. A code the
 * shell does not know is shown as `failed`, so an address someone made up says nothing but that.
 *
 * No imports: the shell bundles this file.
 */
export const refusals = {
  needs_setup:
    "The first account needs the setup address printed where the platform was started.",
  invitation_used: "This invitation link has been used or is not valid.",
  needs_invitation: "Sign-up needs an invitation link from the owner.",
  no_verified_email:
    "Your GitHub account has no verified email address. Verify one on GitHub, then try again.",
  email_taken:
    "An account here already has the email of this GitHub account. Sign in with its password, then connect GitHub in Settings.",
  github_taken:
    "This GitHub account is already connected to another account here.",
  not_started_here:
    "This sign-in with GitHub was not started here, or was already used. Start again.",
  cancelled: "Signing in with GitHub was cancelled.",
  too_many: "Too many sign-in attempts. Wait a minute and try again.",
  failed: "Signing in with GitHub did not work. Try again.",
} as const;

export type RefusalCode = keyof typeof refusals;

export const isRefusalCode = (code: string): code is RefusalCode =>
  Object.hasOwn(refusals, code);

/** The sentence for a code from an address, which anyone could have written. */
export const refusalOf = (code: string | null | undefined) =>
  refusals[code && isRefusalCode(code) ? code : "failed"];
