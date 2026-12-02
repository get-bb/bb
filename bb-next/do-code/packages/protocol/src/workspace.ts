/**
 * Where threads live. Everyone has a `personal` workspace, which only they can see. The `team`
 * is the one workspace a bb next server is: every member can read every thread there that is not
 * private.
 */
export type WorkspaceKind = "personal" | "team";

/**
 * What a member is in the workspace: bb next's `owner` or `member`. `admin` is what Do Code had
 * between them; bb next has none, and what an admin could do the owner does.
 */
export type WorkspaceRole = "owner" | "admin" | "member";

/** The id of a user's personal workspace. It has no record of its own: it is the user. */
export const personalWorkspaceId = (userId: string) => `personal:${userId}`;
export const isPersonalWorkspace = (workspaceId: string) => workspaceId.startsWith("personal:");

/** The colors a team's tile can be: the app's own teal, and the colors agents come in. */
export const WORKSPACE_COLORS = [
  { id: "teal", label: "Teal", hex: "#1d7a7d" },
  { id: "clay", label: "Clay", hex: "#b8674a" },
  { id: "moss", label: "Moss", hex: "#5f8a4e" },
  { id: "plum", label: "Plum", hex: "#7d5a9a" },
  { id: "honey", label: "Honey", hex: "#c9952c" },
  { id: "rose", label: "Rose", hex: "#c0607a" },
  { id: "ink", label: "Ink", hex: "#2f3a52" },
] as const;

export const workspaceColor = (id: string): string =>
  WORKSPACE_COLORS.find((color) => color.id === id)?.hex ?? WORKSPACE_COLORS[0].hex;

/** Someone as others see them: enough to draw their face and say their name. */
export type Person = {
  id: string;
  name: string;
  image: string | null;
};

export type WorkspaceMember = Person & {
  email: string;
  role: WorkspaceRole;
  joinedAt: number;
};

export type WorkspaceSummary = {
  id: string;
  name: string;
  color: string;
  kind: WorkspaceKind;
  /** What the signed-in user is here. */
  role: WorkspaceRole;
  /** Everyone in it. A personal workspace has only its owner. */
  members: WorkspaceMember[];
  createdAt: number;
};

export type WorkspacesState = { workspaces: WorkspaceSummary[] };

/** Where someone is in a workspace right now, as the others see it. */
export type Presence = {
  userId: string;
  /** The thread they have open, if any. */
  threadId: string | null;
  /** They are writing a message in that thread. */
  typing: boolean;
};

/** What a client tells the workspace about itself. Sent whenever it changes. */
export type PresenceUpdate = { threadId: string | null; typing?: boolean };
