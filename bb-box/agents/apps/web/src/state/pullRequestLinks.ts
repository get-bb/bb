// agents: a person linking a pull request to a thread or taking one off it (the thread's panel, a
// link in a reply, the link dialog): `@bb-box/agents-client`'s `createPullRequestLinks` (the github
// plugin's `github.track`, `resources.untrack`), made by the page for the person signed in.
// AtomCommands, as the thread commands they were. See docs/backend-for-front.md, "Pull requests and
// source control".
import type {
  PullRequestKey,
  PullRequestLinks,
} from "@bb-box/agents-client/pullRequestLinks";
import type { AtomCommand, AtomCommandResult } from "~/model/state/atomCommand";
import type { ThreadId } from "@bb-box/agents-shared/types";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { thisPage } from "../page";

let linksStore: Promise<PullRequestLinks | undefined> | undefined;

function pullRequestLinks(): Promise<PullRequestLinks | undefined> {
  if (linksStore !== undefined) return linksStore;
  if (typeof window === "undefined" || window.location === undefined) {
    return Promise.resolve(undefined);
  }
  linksStore = thisPage()
    .pullRequestLinks()
    .catch(() => undefined);
  // Signed out (or not yet known): asked again next time.
  void linksStore.then((links) => {
    if (links === undefined) linksStore = undefined;
  });
  return linksStore;
}

const failed = (error: unknown): AtomCommandResult<void, Error> =>
  AsyncResult.failure(
    Cause.fail(error instanceof Error ? error : new Error(String(error))),
  );

function linksCommand<Input extends { readonly threadId: ThreadId }>(
  label: string,
  run: (links: PullRequestLinks, input: Input) => Promise<void>,
): AtomCommand<Input, void, Error> {
  return {
    label,
    run: async (_registry, input) => {
      const links = await pullRequestLinks();
      if (links === undefined)
        return failed(new Error("You are signed out. Sign in again."));
      try {
        await run(links, input);
        return AsyncResult.success(undefined);
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/** Track the pull request at `url` on the thread. */
export const linkPullRequest = linksCommand<{
  readonly threadId: ThreadId;
  readonly url: string;
}>("agents:pull-requests:link", (links, input) =>
  links.link(input.threadId, input.url),
);

/** Take a pull request off the thread. */
export const unlinkPullRequest = linksCommand<
  { readonly threadId: ThreadId } & PullRequestKey
>("agents:pull-requests:unlink", (links, input) =>
  links.unlink(input.threadId, input),
);
