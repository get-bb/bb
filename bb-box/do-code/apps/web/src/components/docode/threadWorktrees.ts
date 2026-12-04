/**
 * Do Code's own: the worktrees a thread made (`resources.owned` of kind `worktree`), and what
 * archiving or deleting the thread does with them. The server removes a deleted thread's
 * worktrees itself, each only where nothing in it would be lost; keeping them is taking them
 * off the thread's list first. Archiving leaves them unless the person asks.
 */
import { requestConfirmDialogWithOption } from "../../confirmDialog";
import { readLocalApi } from "../../localApi";
import { stackedThreadToast, toastManager } from "~/toasts";
import { api } from "./api";

type OwnedResource = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
};

const at = (threadId: string) => `/resources/${encodeURIComponent(threadId)}`;

/** The worktrees a thread made. None where they cannot be asked for: nothing is offered then. */
export async function ownedWorktrees(
  threadId: string,
): Promise<OwnedResource[]> {
  try {
    const { resources } = await api.get<{ resources: OwnedResource[] }>(
      `${at(threadId)}/owned`,
    );
    return resources.filter((resource) => resource.kind === "worktree");
  } catch {
    return [];
  }
}

/**
 * Ask to go ahead, with a "Remove worktree" box when the threads made any. `remove` is null
 * when there was nothing to ask about.
 */
export async function confirmWithWorktrees(input: {
  readonly message: string;
  readonly threadIds: readonly string[];
  readonly destructive?: boolean;
  /** How the box starts. */
  readonly remove: boolean;
}): Promise<{ confirmed: boolean; remove: boolean | null }> {
  const variant = input.destructive ? "destructive" : "default";
  const owned = (await Promise.all(input.threadIds.map(ownedWorktrees))).flat();
  const asked =
    owned.length === 0
      ? undefined
      : requestConfirmDialogWithOption(input.message, {
          variant,
          option: {
            label: owned.length === 1 ? "Remove worktree" : "Remove worktrees",
            checked: input.remove,
          },
        });
  if (asked !== undefined) {
    const { confirmed, checked } = await asked;
    return { confirmed, remove: checked };
  }
  const confirmed =
    (await readLocalApi()?.dialogs.confirm(input.message, { variant })) ??
    false;
  return { confirmed, remove: null };
}

/** Before a delete: take the thread's worktrees off its list, so that they stay on the machine. */
export async function keepWorktrees(threadId: string): Promise<void> {
  for (const resource of await ownedWorktrees(threadId)) {
    await api
      .delete(`${at(threadId)}/${encodeURIComponent(resource.id)}`)
      .catch(() => {});
  }
}

/** After an archive: remove the thread's worktrees, and say which were kept. */
export async function removeWorktrees(threadId: string): Promise<void> {
  try {
    const { failed } = await api.post<{
      cleaned: string[];
      failed: { title: string; reason: string }[];
    }>(`${at(threadId)}/cleanup`);
    if (failed.length === 0) return;
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: failed.length === 1 ? "Worktree kept" : "Worktrees kept",
        description: failed
          .map((one) => `${one.title}: ${one.reason}`)
          .join("\n"),
      }),
    );
  } catch (cause) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not remove worktree",
        description:
          cause instanceof Error ? cause.message : "An error occurred.",
      }),
    );
  }
}
