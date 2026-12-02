/**
 * Do Code's own: a link that needs a signed-in person (an invitation, a computer to pair)
 * goes through the sign-in page and comes back. `routes/login.tsx` reads `next`.
 */
export const signInPath = (returnTo: string): string =>
  `/login?next=${encodeURIComponent(returnTo)}`;

/**
 * Where to go once signed in: the `next` of `/login?next=/invite/…` if it is a path of this
 * app (one leading slash, so never another site), else the app itself.
 */
export function afterSignInPath(search: string): string {
  const next = new URLSearchParams(search).get("next");
  return next !== null && /^\/(?![/\\])/.test(next) ? next : "/";
}

/** What an OAuth sign-in that failed says when it sends the browser back here. */
const OAUTH_ERROR_PARAMS = ["error", "error_description"] as const;

/** The words for a failed OAuth sign-in in the address, or null when there is none. */
export function oauthErrorOf(search: string): string | null {
  const params = new URLSearchParams(search);
  const code = params.get("error");
  if (code === null) return null;
  const description = params.get("error_description");
  if (description !== null && description.trim().length > 0) return description;
  if (code === "signup_not_allowed") return "Sign-up is by invitation on this deployment.";
  if (code === "account_not_linked") {
    return "That GitHub account is not linked to a Do Code account yet. Sign in with your email and password, then link GitHub under Settings, Account.";
  }
  if (code === "account_already_linked_to_different_user") {
    return "That GitHub account is already linked to another Do Code account.";
  }
  if (code === "unable_to_link_account") {
    return "GitHub did not say that the account's email address is verified, so it was not linked.";
  }
  if (code === "access_denied") return "GitHub sign-in was cancelled.";
  return `Signing in with GitHub did not work (${code}).`;
}

/** The address's query without what a failed OAuth sign-in added to it. */
export function withoutOAuthError(search: string): string {
  const params = new URLSearchParams(search);
  for (const name of OAUTH_ERROR_PARAMS) params.delete(name);
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}
