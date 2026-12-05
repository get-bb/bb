import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import { type MouseEvent } from "react";

import { sourceControlClients } from "~/model/sourceControlClients";
import { type ChangeRequestLink } from "@bb-box/agents-shared/changeRequestUrl";

import { useOpenLink } from "../browser/useOpenLink";
import { stackedThreadToast, toastManager } from "~/toasts";
import type { EnvironmentProject } from "~/model/state/shell";

export {
  parseChangeRequestUrl,
  type ChangeRequestLink,
  gitHubPullRequestBrowserUrl,
  pullRequestCandidateUrlFromReferenceAutolink,
  matchesLinkedPullRequestUrl,
  changeRequestRepositoryUrl,
} from "@bb-box/agents-shared/changeRequestUrl";

export function findProjectForChangeRequest(
  projects: ReadonlyArray<EnvironmentProject>,
  link: ChangeRequestLink,
): EnvironmentProject | undefined {
  return projects.find((project) => {
    const identity = project.repositoryIdentity;
    return (
      identity?.provider !== undefined &&
      sourceControlClients
        .get(identity.provider)
        .isChangeRequestInRepository(identity, link)
    );
  });
}

export function findProjectOnChangeRequestHost(
  projects: ReadonlyArray<EnvironmentProject>,
  link: ChangeRequestLink,
): EnvironmentProject | undefined {
  const own = findProjectForChangeRequest(projects, link);
  if (own !== undefined) return own;
  return projects.find((project) => {
    const identity = project.repositoryIdentity;
    return (
      identity?.provider !== undefined &&
      sourceControlClients
        .get(identity.provider)
        .canReadChangeRequestOnHost(identity, link)
    );
  });
}

export function shouldOpenPullRequestExternally(
  event: Pick<MouseEvent<HTMLElement>, "metaKey" | "ctrlKey"> &
    Partial<Pick<MouseEvent<HTMLElement>, "button">>,
): boolean {
  return event.metaKey || event.ctrlKey || event.button === 1;
}

export function useOpenPrLink(threadRef?: ScopedThreadRef) {
  const openLink = useOpenLink(threadRef);
  return (
    event: MouseEvent<HTMLElement>,
    prUrl: string,
    targetThreadRef?: ScopedThreadRef,
  ) => {
    if (event.button > 1) return false;
    event.stopPropagation();
    const openInBrowser = shouldOpenPullRequestExternally(event);
    const isAnchor =
      event.currentTarget instanceof HTMLAnchorElement &&
      event.currentTarget.href.length > 0;
    // A real link already knows how to cmd/ctrl/middle-click. Leave its default
    // action alone so the browser opens
    // the host. Buttons have no href, so they still go through openExternal.
    if (openInBrowser && isAnchor) return false;

    event.preventDefault();

    void openLink(prUrl, { event, threadRef: targetThreadRef }).catch(
      (error: unknown) => {
        console.error(error);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Unable to open pull request link",
            description:
              error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      },
    );
    return false;
  };
}
