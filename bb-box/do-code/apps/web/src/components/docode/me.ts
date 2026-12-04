/**
 * Do Code's own: the signed-in person (`users.current`), and whether they are the owner of the
 * server everyone here is in, who alone changes what everyone shares. One store for the whole
 * app, read on first use.
 *
 * The shape is the server's (`CurrentUser` in `packages/plugin/src/core-contracts.ts`); the
 * role is the platform's, as it opened the frame.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { frame, inFrame } from "../../frame";
import { api, errorMessage } from "./api";

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly image?: string | null;
}

export interface CurrentUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /** Their picture's address: their own, their GitHub account's, or null for their initials. */
  readonly image: string | null;
  /** Their linked GitHub account's picture, which they can go back to; null with none linked. */
  readonly githubImage: string | null;
  readonly defaults: {
    readonly model: string | null;
    readonly thinking: string | null;
  };
}

interface MeStore {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: string | null;
  readonly me: CurrentUser | null;
  readonly reload: () => Promise<void>;
}

export const useMeStore = create<MeStore>((set, get) => ({
  status: "idle",
  error: null,
  me: null,
  reload: async () => {
    if (get().status === "idle") set({ status: "loading" });
    try {
      const me = await api.get<CurrentUser>("/users/me");
      set({ status: "ready", error: null, me });
    } catch (cause) {
      set({
        status: get().me !== null ? "ready" : "error",
        error: errorMessage(cause),
      });
    }
  },
}));

export interface DoCodeMe {
  readonly status: MeStore["status"];
  readonly error: string | null;
  readonly me: CurrentUser | null;
  /** The owner of the server: may change what everyone shares. */
  readonly isOwner: boolean;
  /** Why an owner-only control is disabled, or `null` for the owner. */
  readonly ownerOnlyReason: string | null;
  readonly reload: () => Promise<void>;
}

export const OWNER_ONLY_REASON = "Only the owner can change this.";

/** The store, read on first use. */
export function useDoCodeMe(): DoCodeMe {
  const store = useMeStore();
  const { status, reload } = store;
  useEffect(() => {
    if (status === "idle") void reload();
  }, [status, reload]);
  const isOwner = inFrame() && frame().me.role === "owner";
  return {
    status: store.status,
    error: store.error,
    me: store.me,
    isOwner,
    ownerOnlyReason: isOwner ? null : OWNER_ONLY_REASON,
    reload: store.reload,
  };
}
