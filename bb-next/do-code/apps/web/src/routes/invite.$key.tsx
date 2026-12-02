// do-code: where an invitation's link lands: what the person is joining, accept or decline.
import { createFileRoute, redirect } from "@tanstack/react-router";

import { InvitationPage } from "../components/docode/InvitationPage";
import { signInPath } from "../components/docode/signInBounce";

export const Route = createFileRoute("/invite/$key")({
  beforeLoad: ({ context, location }) => {
    if (context.authGateState.status !== "authenticated") {
      throw redirect({ href: signInPath(location.href), replace: true });
    }
  },
  component: InviteRouteView,
});

function InviteRouteView() {
  const { key } = Route.useParams();
  return <InvitationPage invitationKey={key} />;
}
