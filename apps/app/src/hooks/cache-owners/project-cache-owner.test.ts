import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import {
  makeProjectResponse,
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  compactSidebarNavigationQueryKey,
  sidebarNavigationQueryKey,
} from "../queries/query-keys";
import { applyProjectCreateResult } from "./project-cache-owner";

it.each([
  { view: "full", key: sidebarNavigationQueryKey() },
  { view: "compact", key: compactSidebarNavigationQueryKey() },
])(
  "makes a created project selectable before the $view sidebar refetch",
  ({ key, view }) => {
    const queryClient = new QueryClient();
    const navigation = makeSidebarBootstrapResponse(
      view === "compact"
        ? { page: { nextCursor: "next", hasUnread: false, pendingCount: 0 } }
        : {},
    );
    queryClient.setQueryData(key, navigation);
    const project = makeProjectResponse({ id: "proj_new", name: "New" });

    applyProjectCreateResult({ queryClient, project });

    expect(queryClient.getQueryData(key)).toEqual({
      ...navigation,
      projects: [
        ...navigation.projects,
        makeProjectWithThreadsResponse(project),
      ],
    });
  },
);
