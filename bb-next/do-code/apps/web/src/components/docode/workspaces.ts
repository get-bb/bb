/**
 * Do Code's own: the signed-in person, and the workspace the "Workspace" settings pages apply
 * to: the one the platform opened the app in. One store for the whole app, read on first use.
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

export interface CurrentUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /** Their picture's address: their own, their GitHub account's, or null for their initials. */
  readonly image: string | null;
  /** Their linked GitHub account's picture, which they can go back to; null with none linked. */
  readonly githubImage: string | null;
  readonly defaults: { readonly model: string | null; readonly thinking: string | null };
}

interface WorkspacesStore {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: string | null;
  readonly me: CurrentUser | null;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
  readonly selectedId: string | null;
  readonly reload: () => Promise<void>;
}

/** The workspace the person acts in, if they are in it; else their personal one, else the first. */
function resolveSelected(workspaces: ReadonlyArray<WorkspaceSummary>): string | null {
  return (
    (workspaces.find((workspace) => workspace.kind === "personal") ?? workspaces[0])?.id ?? null
  );
}

export const useWorkspacesStore = create<WorkspacesStore>((set, get) => ({
  status: "idle",
  error: null,
  me: null,
  workspaces: [],
  selectedId: null,
  reload: async () => {
    if (get().status === "idle") set({ status: "loading" });
    try {
      const [state, me] = await Promise.all([
        api.get<{ workspaces: WorkspaceSummary[] }>("/workspaces"),
        api.get<CurrentUser>("/users/me"),
      ]);
      set({
        status: "ready",
        error: null,
        me,
        workspaces: state.workspaces,
        selectedId: resolveSelected(state.workspaces),
      });
    } catch (cause) {
      set({ status: get().workspaces.length > 0 ? "ready" : "error", error: errorMessage(cause) });
    }
  },
}));

export interface DoCodeWorkspaces {
  readonly status: WorkspacesStore["status"];
  readonly error: string | null;
  readonly me: CurrentUser | null;
  readonly workspaces: ReadonlyArray<WorkspaceSummary>;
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
    workspace,
    personal,
    isAdmin,
    isOwner,
    adminOnlyReason: isAdmin ? null : ADMIN_ONLY_REASON,
    reload: store.reload,
  };
}

export const workspaceLabel = (workspace: WorkspaceSummary): string =>
  workspace.kind === "personal" ? "Personal" : workspace.name;
