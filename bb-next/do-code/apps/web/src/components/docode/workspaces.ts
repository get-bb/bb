/**
 * Do Code's own: the signed-in person, their workspaces, and which workspace the "Workspace"
 * settings pages apply to. One store for the whole app, read on first use, so a page that
 * creates or leaves a team has only to call `reload()` for every picker to follow.
 *
 * The shapes are the server's (`packages/protocol/src/workspace.ts`, `core-contracts.ts`).
 */
import { useEffect } from "react";
import { create } from "zustand";

import { api, errorMessage } from "./api";

export type WorkspaceRole = "owner" | "admin" | "member";
export type WorkspaceKind = "personal" | "team";

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly image?: string | null;
}

export interface WorkspaceMember extends Person {
  readonly email: string;
  readonly role: WorkspaceRole;
  readonly joinedAt: number;
}

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly kind: WorkspaceKind;
  /** What the signed-in person is here. */
  readonly role: WorkspaceRole;
  readonly members: ReadonlyArray<WorkspaceMember>;
  readonly createdAt: number;
}

/** An invitation as the invited person sees it; see `InvitationPreview` in the protocol. */
export interface InvitationPreview {
  readonly [field: string]: unknown;
}

export interface CurrentUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /** Their picture's address: their own, their GitHub account's, or null for their initials. */
  readonly image: string | null;
  /** Their linked GitHub account's picture, which they can go back to; null with none linked. */
  readonly githubImage: string | null;
  readonly defaults: { readonly model: string | null; readonly thinking: string | null };
  /** Whether people in a channel can steer the sessions this person pays for. */
  readonly othersSteer: boolean;
}

interface WorkspacesStore {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: string | null;
  readonly me: CurrentUser | null;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly invitations: ReadonlyArray<InvitationPreview>;
  readonly selectedId: string | null;
  readonly reload: () => Promise<void>;
  readonly select: (workspaceId: string) => void;
}

const SELECTED_KEY = "docode:settings-workspace";

/**
 * The workspace the person is acting in: where their next thread lives and which team the Team
 * page shows (`people/store.ts` writes it; "personal" for their own). The settings pages start
 * from it, and keep a pick of their own only until it next changes.
 */
const ACTIVE_KEY = "docode:active-workspace";

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const readSelected = (): string | null => read(SELECTED_KEY) ?? read(ACTIVE_KEY);

/** The person now acts in this workspace (`null`: their personal one): the pickers follow. */
export function followActiveWorkspace(workspaceId: string | null, remembered = false): void {
  const wanted = workspaceId ?? "personal";
  if (read(ACTIVE_KEY) === wanted) return;
  try {
    window.localStorage.setItem(ACTIVE_KEY, wanted);
    // Read back at boot, it is no new choice: a pick made on a settings page stands.
    if (remembered) return;
    window.localStorage.removeItem(SELECTED_KEY);
  } catch {
    // Private mode: the pickers follow for the page.
  }
  const { status, workspaces } = useWorkspacesStore.getState();
  if (status !== "ready") return;
  useWorkspacesStore.setState({ selectedId: resolveSelected(workspaces, workspaceId) });
}

/** The chosen workspace if the person is still in it, else their personal one, else the first. */
function resolveSelected(
  workspaces: ReadonlyArray<WorkspaceSummary>,
  wanted: string | null,
): string | null {
  if (wanted !== null && workspaces.some((workspace) => workspace.id === wanted)) return wanted;
  return (workspaces.find((workspace) => workspace.kind === "personal") ?? workspaces[0])?.id ?? null;
}

export const useWorkspacesStore = create<WorkspacesStore>((set, get) => ({
  status: "idle",
  error: null,
  me: null,
  workspaces: [],
  invitations: [],
  selectedId: null,
  reload: async () => {
    if (get().status === "idle") set({ status: "loading" });
    try {
      const [state, me] = await Promise.all([
        api.get<{ workspaces: WorkspaceSummary[]; invitations: InvitationPreview[] }>(
          "/workspaces",
        ),
        api.get<CurrentUser>("/users/me"),
      ]);
      set({
        status: "ready",
        error: null,
        me,
        workspaces: state.workspaces,
        invitations: state.invitations,
        selectedId: resolveSelected(state.workspaces, get().selectedId ?? readSelected()),
      });
    } catch (cause) {
      set({ status: get().workspaces.length > 0 ? "ready" : "error", error: errorMessage(cause) });
    }
  },
  select: (workspaceId) => {
    try {
      window.localStorage.setItem(SELECTED_KEY, workspaceId);
    } catch {
      // Private mode: the choice lasts for the page.
    }
    set({ selectedId: workspaceId });
  },
}));

export interface DoCodeWorkspaces {
  readonly status: WorkspacesStore["status"];
  readonly error: string | null;
  readonly me: CurrentUser | null;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly invitations: ReadonlyArray<InvitationPreview>;
  /** The workspace the "Workspace" pages apply to; `null` until the list is in. */
  readonly workspace: WorkspaceSummary | null;
  /** The person's own workspace, which the "You" pages write to where a scope is needed. */
  readonly personal: WorkspaceSummary | null;
  /** Owner or admin of `workspace`: may change its settings. */
  readonly isAdmin: boolean;
  readonly isOwner: boolean;
  /** Why an admin-only control is disabled, or `null` for an admin. */
  readonly adminOnlyReason: string | null;
  readonly reload: () => Promise<void>;
  readonly select: (workspaceId: string) => void;
}

export const ADMIN_ONLY_REASON = "Only an owner or admin of this workspace can change this.";

/** The store, read on first use. */
export function useDoCodeWorkspaces(): DoCodeWorkspaces {
  const store = useWorkspacesStore();
  const { status, reload } = store;
  useEffect(() => {
    if (status === "idle") void reload();
  }, [status, reload]);
  const workspace = store.workspaces.find((item) => item.id === store.selectedId) ?? null;
  const personal = store.workspaces.find((item) => item.kind === "personal") ?? null;
  const isOwner = workspace?.role === "owner";
  const isAdmin = isOwner || workspace?.role === "admin";
  return {
    status: store.status,
    error: store.error,
    me: store.me,
    workspaces: store.workspaces,
    invitations: store.invitations,
    workspace,
    personal,
    isAdmin,
    isOwner,
    adminOnlyReason: isAdmin ? null : ADMIN_ONLY_REASON,
    reload: store.reload,
    select: store.select,
  };
}

export const workspaceLabel = (workspace: WorkspaceSummary): string =>
  workspace.kind === "personal" ? "Personal" : workspace.name;
