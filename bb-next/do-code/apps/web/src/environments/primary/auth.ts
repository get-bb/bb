// do-code: whether this browser is signed in, for the routes that are a signed-in person's
// (`authGateState`): who the page knows is signed in (`Page.signedIn`, the gateway's
// `/api/v1/session`, or whoever was signed in here last when the gateway cannot be reached).
// Signing in and out load the page again.
import { thisPage } from "../../page";

export type ServerAuthGateState = { status: "authenticated" } | { status: "requires-auth" };

/** The question in the air, which every route loading meanwhile waits for. */
let asking: Promise<ServerAuthGateState> | null = null;
/** Signed in: kept for the life of the page. Signed out is asked again. */
let authenticated: ServerAuthGateState | null = null;

export function resolveInitialServerAuthGateState(): Promise<ServerAuthGateState> {
  if (authenticated !== null) return Promise.resolve(authenticated);
  const next = (asking ??= thisPage()
    .signedIn()
    .then((user): ServerAuthGateState => {
      if (user === undefined) return { status: "requires-auth" };
      return (authenticated = { status: "authenticated" });
    })
    .finally(() => {
      if (asking === next) asking = null;
    }));
  return next;
}

export function __resetServerAuthBootstrapForTests() {
  asking = null;
  authenticated = null;
}
