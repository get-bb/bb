import { createFileRoute, redirect } from "@tanstack/react-router";

import { afterSignInPath } from "../components/docode/signInBounce";
import { WelcomeFlow } from "../components/docode/WelcomeFlow";

/**
 * Do Code's first run. A new account is sent here once it is made, with `next` naming where
 * it was headed (an invitation, a computer to pair); the last step goes on there, or home.
 */
export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context }) => {
    if (context.authGateState.status !== "authenticated") {
      throw redirect({ to: "/login", replace: true });
    }
  },
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  return <WelcomeFlow next={afterSignInPath(window.location.search)} />;
}
