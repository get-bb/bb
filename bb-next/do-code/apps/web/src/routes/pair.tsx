import { createFileRoute, redirect } from "@tanstack/react-router";

import { PairComputerPage, pairingCodeOf } from "../components/docode/PairComputerPage";

/**
 * `/pair?code=…` is where a computer's daemon sends its owner to confirm it. Without a code there
 * is nothing to pair.
 */
export const Route = createFileRoute("/pair")({
  beforeLoad: ({ location }) => {
    const pairingCode = pairingCodeOf(location.search);
    if (pairingCode === null) throw redirect({ to: "/", replace: true });
    return { pairingCode };
  },
  component: PairRouteView,
});

function PairRouteView() {
  const { pairingCode } = Route.useRouteContext();
  return <PairComputerPage code={pairingCode} />;
}
