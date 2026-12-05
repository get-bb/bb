// A person linking a pull request to a thread, or taking one off it (the thread's panel, a link in
// a reply): the github plugin's `github.track` reads one by its address as the thread's owner and
// tracks it; `resources.untrack` takes the tracked one off the thread's resources and leaves GitHub
// alone. Each is a command on the thread's row (`ThreadRows.act`): one after another, and the row
// read again after it. See docs/backend-for-front.md, "Pull requests and source control".
import { PULL_REQUEST_KIND, type Resource } from "@bb-box/agents-protocol";
import type { ThreadRows } from "./threadRows.ts";

/** A pull request as a link names it: its host, `owner/repo` and number. */
export type PullRequestKey = {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
};

/** The words a refusal to take off a pull request the thread does not track says. */
export const NOT_TRACKED = "That pull request is not on this thread's list.";

/** A host as links compare them: lower case, without a port. */
const linkHost = (host: string): string =>
  host.toLowerCase().replace(/:\d+$/, "");

/** The thread's resource that tracks this pull request, if one does. */
export function pullRequestResourceOf(
  resources: readonly Resource[],
  key: PullRequestKey,
): Resource | undefined {
  return resources.find((one) => {
    if (one.kind !== PULL_REQUEST_KIND) return false;
    const data = one.data as {
      host?: unknown;
      owner?: unknown;
      repo?: unknown;
      number?: unknown;
    };
    return (
      linkHost(String(data.host)) === linkHost(key.host) &&
      `${String(data.owner)}/${String(data.repo)}`.toLowerCase() ===
        key.repository.toLowerCase() &&
      data.number === key.number
    );
  });
}

export type PullRequestLinks = ReturnType<typeof createPullRequestLinks>;

export function createPullRequestLinks(options: {
  rows: Pick<ThreadRows, "act">;
  /** The thread's state, as the page holds it or as the gateway says it now. */
  state(threadId: string): Promise<{ resources?: readonly Resource[] }>;
}) {
  return {
    /** Track the pull request at this address on the thread. */
    async link(threadId: string, url: string): Promise<void> {
      await options.rows.act(threadId, "github.track", { url });
    },
    /** Take this pull request off the thread; refused when the thread does not track it. */
    async unlink(threadId: string, key: PullRequestKey): Promise<void> {
      const resources = (await options.state(threadId)).resources ?? [];
      const resource = pullRequestResourceOf(resources, key);
      if (resource === undefined) throw new Error(NOT_TRACKED);
      await options.rows.act(threadId, "resources.untrack", {
        resourceId: resource.id,
      });
    },
  };
}
