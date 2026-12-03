import { createFileRoute, notFound } from "@tanstack/react-router";

// do-code: pages the app no longer has. Their addresses would read as threads here;
// they are not found, as they were before threads moved to `/$threadId`.
const REMOVED_PAGES = new Set(["pull-requests", "connect", "usage", "welcome"]);

// The view lives in the `_chat` layout (see ThreadRouteView) so a draft's
// promotion onto this route keeps the same ChatView mounted.
export const Route = createFileRoute("/_chat/$threadId")({
  beforeLoad: ({ params }) => {
    if (REMOVED_PAGES.has(params.threadId)) throw notFound();
  },
  component: () => null,
});
