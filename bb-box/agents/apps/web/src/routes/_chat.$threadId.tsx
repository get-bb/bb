import { createFileRoute, notFound } from "@tanstack/react-router";

import { threadReadyToOpen } from "../state/threadViews";

// agents: pages the app no longer has. Their addresses would read as threads here;
// they are not found, as they were before threads moved to `/$threadId`.
const REMOVED_PAGES = new Set(["pull-requests", "connect", "usage", "welcome"]);

// The view lives in the `_chat` layout (see ThreadRouteView) so a draft's
// promotion onto this route keeps the same ChatView mounted.
export const Route = createFileRoute("/_chat/$threadId")({
  beforeLoad: ({ params }) => {
    if (REMOVED_PAGES.has(params.threadId)) throw notFound();
  },
  // agents: the thread on screen stays until this one can be drawn whole (its state read), at
  // most a second: switching threads goes from one to the other in one step.
  loader: ({ params }) => threadReadyToOpen(params.threadId),
  component: () => null,
});
