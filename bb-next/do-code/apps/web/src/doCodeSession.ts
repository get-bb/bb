/**
 * Whether this page's browser is signed in, for the code that decides whether to connect to
 * the server. A signed-out browser has nothing to connect with: the server refuses the socket
 * with 401, which the browser writes to the console on the sign-in page.
 *
 * The answer is the one the root route already asks for (`/api/auth/session`, through
 * `resolveInitialServerAuthGateState`, which shares one request between callers). Signing in
 * and signing out both load the page again (`routes/login.tsx`, `DoCodeAccountMenu.tsx`), so
 * "signed out" is kept for the life of the page and not asked again on every poll.
 */
import { resolveInitialServerAuthGateState } from "./environments/primary/auth";

let signedOut = false;

export async function doCodeSignedIn(): Promise<boolean> {
  if (signedOut) return false;
  try {
    const state = await resolveInitialServerAuthGateState();
    signedOut = state.status === "requires-auth";
  } catch {
    // Not known (the server did not answer): connect anyway, and let the connection's own
    // retrying and error reporting run.
    return true;
  }
  return !signedOut;
}

export function __resetDoCodeSessionForTests() {
  signedOut = false;
}
