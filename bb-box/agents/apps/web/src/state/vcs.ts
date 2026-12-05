// agents: the state of the repository a thread works in, as atoms over the page's panels
// (`@bb-box/agents-client`'s `repository.follow`: the git plugin's `git.status`). The open thread's
// header and details card follow it as the open thread; the Diff panel as an open panel, which
// also looks by the clock.
import type { Follower, RepositoryStatus } from "@bb-box/agents-client/panels";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";

import { threadPanels } from "./panels";

export type { RepositoryStatus } from "@bb-box/agents-client/panels";

/** How long a status nobody reads keeps being followed, for a quick return to it. */
const STATUS_IDLE_TTL_MS = 10_000;

const statusFamily = Atom.family((key: string) => {
  const [place, follower] = JSON.parse(key) as [string, Follower];
  return Atom.make((get): AsyncResult.AsyncResult<RepositoryStatus, Error> => {
    let stop = () => {};
    let alive = true;
    get.addFinalizer(() => {
      alive = false;
      stop();
    });
    void threadPanels().then((panels) => {
      if (!alive) return;
      if (panels === undefined) {
        return get.setSelf(
          AsyncResult.failure(
            Cause.fail(new Error("You are signed out. Sign in again.")),
          ),
        );
      }
      stop = panels.repository.follow(place, follower, (status) =>
        get.setSelf(AsyncResult.success(status)),
      );
    });
    return AsyncResult.initial(true);
  }).pipe(
    Atom.setIdleTTL(STATUS_IDLE_TTL_MS),
    Atom.withLabel(`agents-repository:${key}`),
  );
});

/**
 * The state of the repository at a thread's place (its `worktreePath`), as the open thread
 * follows it or, with `panel`, as an open Diff panel does. Refreshing the atom looks again.
 */
export const repositoryStatusAtom = (
  place: string,
  follower: Follower = "thread",
) => statusFamily(JSON.stringify([place, follower]));
