import { createFileRoute, redirect } from "@tanstack/react-router";

// do-code: threads used to live at `/<environment>/<thread>`. Those addresses, in old links,
// bookmarks and history, open the thread at its own `/<thread>`, keeping what follows the path.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  beforeLoad: ({ params }) => {
    // `/settings/<page>` with no page of that name (a removed one, say) would read as a
    // thread here, in an environment called "settings": it opens General instead.
    if (params.environmentId === "settings") {
      throw redirect({ to: "/settings/general", replace: true });
    }
    throw redirect({
      to: "/$threadId",
      params: { threadId: params.threadId },
      search: true,
      hash: true,
      replace: true,
    });
  },
  component: () => null,
});
