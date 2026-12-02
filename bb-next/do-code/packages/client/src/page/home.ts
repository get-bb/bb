// Where a person's new thread lives: which of their workspaces, and whether teammates see it.
// The web app says it to the gateway in two parts:
//
// - `users.home` (`/api/v1/users/me/home`): the workspace the person is acting in. The default
//   a new draft is drawn with, remembered across tabs, restarts and isolates. No launch reads it.
// - `threads.setDestination` (`/api/v1/threads/<id>/destination`): the tab that sends a draft
//   says, just before its launch, where that draft shows it lives, naming the first message the
//   launch will carry. A launch reads the statement made for its own thread and message
//   (`threads.destination`, here), and no other. Two tabs of one browser can hold the same
//   draft, under one thread id, and show different places for it: each states its own message,
//   so neither can move the other's launch. A thread made by a `thread.create` command (a plan
//   carried out in a new thread) has no first message and an id no other tab knows: its tab
//   says where the thread it came from lives.
//
// A thread nobody made a statement for is the person's own, in their personal workspace:
// never the wrong audience, whichever request was lost, late, or answered out of order.
//
// Opening a teammate's thread is the page's own (`ThreadRows.open`, @do-code/client).
import { runCall } from "./calls.ts";
import type { Viewer } from "./viewer.ts";

/**
 * Where a new thread lives (`users.home`): `workspaceId` null is their personal workspace.
 * `private` only means something in a team.
 */
export type NewThreadHome = { workspaceId: string | null; private: boolean };

const PERSONAL: NewThreadHome = { workspaceId: null, private: false };
/**
 * What a statement is for: the launch that carries this first message, or the `thread.create`
 * command for a thread id the tab has just made up (a plan carried out in a new thread), which
 * no other tab can hold.
 */
export type PlaceFor = { messageId: string } | { command: true };

export function parseHome(value: unknown): NewThreadHome {
  if (typeof value !== "object" || value === null) return PERSONAL;
  const { workspaceId, private: hidden } = value as { workspaceId?: unknown; private?: unknown };
  if (typeof workspaceId !== "string" || workspaceId === "") return PERSONAL;
  return { workspaceId, private: hidden === true };
}

/**
 * What `threads.create` is given for a thread this person launches with this first message:
 * what was said for that very launch. Nothing when nothing was said, for their personal
 * workspace, and when the team is no longer one of theirs: the thread is then their own, which
 * is never the wrong audience.
 */
export async function newThreadPlace(
  viewer: Viewer,
  threadId?: string,
  what?: PlaceFor,
): Promise<{ workspaceId?: string; private?: boolean }> {
  if (threadId === undefined || what === undefined) return {};
  // A statement that cannot be read never stops a launch: the thread is then their own.
  const told = (await runCall(viewer, {
    op: "threads.destination",
    input: {
      id: threadId,
      ...("command" in what ? { command: true } : { messageId: what.messageId }),
    },
  }).catch(() => undefined)) as { home?: unknown } | undefined;
  const home = parseHome(told?.home);
  if (home.workspaceId === null) return {};
  const listed = (await runCall(viewer, { op: "workspaces.list", input: {} }).catch(
    () => ({}),
  )) as {
    workspaces?: { id: string; kind?: string }[];
  };
  const team = listed.workspaces?.find((workspace) => workspace.id === home.workspaceId);
  if (team === undefined || team.kind === "personal") return {};
  return { workspaceId: team.id, ...(home.private ? { private: true } : {}) };
}
