/**
 * do-code: Channels on a phone (docs/proposals/channels.md, section 21). Below the app's `md`
 * breakpoint there is one column and the person goes deeper and comes back: the list (the
 * sidebar's drawer, at `/channels`), a place, a thread. Each step down is an entry of the
 * browser's history marked `doCodeChannelsUp`, so that the browser's Back and the page's own
 * back controls do the same: thread, place, list. A place or a thread reached any other way (a
 * link, a reload, the inbox) has the steps above it put under it first.
 */
import { useLocation, useRouter } from "@tanstack/react-router";
import { useLayoutEffect } from "react";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** This entry is one step down from the entry under it: a place over the list, a thread over its place. */
    doCodeChannelsUp?: boolean;
  }
}

/** The state of an entry one step down from the entry under it. */
export const STEP_DOWN = { doCodeChannelsUp: true } as const;

/** Whether the entry shown is one step down from the entry under it. */
export function useSteppedDown(): boolean {
  return useLocation({ select: (location) => location.state.doCodeChannelsUp === true });
}

/**
 * On a phone, a place or a thread opened without the steps above it under it (a link, a reload,
 * the inbox's link to a session's thread) has them put there: the list, then the place, then the
 * thread, each a step down from the one before, with the same page shown. Whether the place is
 * the page shown: it stays a moment while the router moves away from it.
 */
export function usePhoneSteps(input: {
  phone: boolean;
  workspaceId: string;
  channelId: string;
  thread: string | undefined;
}) {
  const router = useRouter();
  const steppedDown = useSteppedDown();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { phone, workspaceId, channelId, thread } = input;
  const place = router.buildLocation({
    to: "/channels/$workspaceId/$channelId",
    params: { workspaceId, channelId },
  }).href;
  // The page stays a moment while the router moves away from it (back to the list, say).
  const here = pathname === place;
  useLayoutEffect(() => {
    if (!phone || steppedDown || !here) return;
    // The router's history keeps only the last of the changes made in one go: each is written
    // to the browser's at once, so that each is an entry of its own.
    router.history.replace(router.buildLocation({ to: "/channels" }).href);
    router.history.flush();
    router.history.push(place, STEP_DOWN);
    router.history.flush();
    if (thread !== undefined) {
      router.history.push(
        router.buildLocation({
          to: "/channels/$workspaceId/$channelId",
          params: { workspaceId, channelId },
          search: { thread },
        }).href,
        STEP_DOWN,
      );
      router.history.flush();
    }
  }, [phone, steppedDown, here, place, router, workspaceId, channelId, thread]);
  return here;
}

/**
 * Back `steps` steps (to the place from a thread, to the list from a place or two from a thread),
 * as the browser's Back would; `otherwise` where the entry shown is not a step down.
 */
export function useStepUp(): (steps: number, otherwise: () => void) => void {
  const router = useRouter();
  const steppedDown = useSteppedDown();
  return (steps, otherwise) => {
    if (steppedDown) router.history.go(-steps);
    else otherwise();
  };
}
