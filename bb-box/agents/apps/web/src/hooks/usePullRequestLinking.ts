import type { PullRequestFact } from "@bb-box/agents-protocol";
import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import { canonicalRepositoryKey } from "@bb-box/agents-shared/sourceControl";
import { parseChangeRequestUrl } from "~/lib/openPullRequestLink";
import { isPullRequest } from "~/pullRequests";
import { linkPullRequest, unlinkPullRequest } from "~/state/pullRequestLinks";
import { useAtomCommand } from "~/state/use-atom-command";

export function usePullRequestLinking() {
  const link = useAtomCommand(linkPullRequest, { reportFailure: false });
  const unlink = useAtomCommand(unlinkPullRequest, { reportFailure: false });
  const canLink = (url: string) => parseChangeRequestUrl(url) !== null;
  const isLinked = (
    thread: {
      readonly pullRequests?: readonly PullRequestFact[];
    } | null,
    url: string,
  ) => {
    if (thread === null) return false;
    const parsed = parseChangeRequestUrl(url);
    return (
      parsed !== null &&
      (thread.pullRequests ?? []).some((pr) => isPullRequest(pr, parsed))
    );
  };
  const changeLink = async (
    threadRef: ScopedThreadRef,
    url: string,
    linked: boolean,
  ) => {
    const parsed = parseChangeRequestUrl(url);
    if (parsed === null || (linked && !canLink(url)))
      throw new Error("The pull request is not available in this environment.");
    // As a link compares them: the address's authority where it names one, made canonical.
    const canonical = canonicalRepositoryKey(
      `${(parsed.authority ?? parsed.host).trim().toLowerCase()}/${parsed.repository.trim().toLowerCase()}`,
    );
    const separator = canonical.indexOf("/");
    const result = await (linked
      ? link({ threadId: threadRef.threadId, url })
      : unlink({
          threadId: threadRef.threadId,
          host: canonical.slice(0, separator),
          repository: canonical.slice(separator + 1),
          number: parsed.number,
        }));
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result))
        throw new Error("Link update interrupted.");
      throw squashAtomCommandFailure(result);
    }
  };
  return { canLink, isLinked, changeLink };
}
