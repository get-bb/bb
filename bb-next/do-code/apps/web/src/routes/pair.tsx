import { createFileRoute, redirect } from "@tanstack/react-router";

import { PairComputerPage, pairingCodeOf } from "../components/docode/PairComputerPage";
import { signInPath } from "../components/docode/signInBounce";

/**
 * `/pair?code=…` is where a computer's daemon sends its owner to confirm it. Signed out, the
 * link comes back here after the sign-in page. Without a code there is nothing to pair.
 */
export const Route = createFileRoute("/pair")({
  beforeLoad: ({ context, location }) => {
    const pairingCode = pairingCodeOf(location.search);
    if (context.authGateState.status !== "authenticated") {
      throw pairingCode === null
        ? redirect({ to: "/login", replace: true })
        : redirect({ href: signInPath(location.href), replace: true });
    }
    if (pairingCode === null) throw redirect({ to: "/", replace: true });
    return { pairingCode };
  },
  component: PairRouteView,
});

function PairRouteView() {
  const { pairingCode } = Route.useRouteContext();
  return <PairComputerPage code={pairingCode} />;
}
