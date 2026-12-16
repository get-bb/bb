import { defineService, local } from "./contract.js";
import type { ThreadDetail } from "./thread-directory.js";
import type { TurnInput, TurnExecution } from "./queue.js";
import type { Json } from "./schema.js";

type Branch =
  | { kind: "existing"; name: string }
  | { kind: "new"; baseBranch: string };
type HostWorkspace =
  | { type: "unmanaged"; path: string | null; branch?: Branch }
  | {
      type: "managed-worktree";
      baseBranch: { kind: "named"; name: string } | { kind: "default" };
    };
export type ThreadPlacement =
  | { type: "reuse"; environmentId: string }
  | { type: "project-default" }
  | { type: "host"; hostId: string; workspace: HostWorkspace }
  | { type: "host"; hostId?: string; workspace: { type: "personal" } }
  | {
      type: "provider";
      environmentProviderId: string;
      inputs?: Json;
      machine?:
        | { type: "existing"; hostId: string }
        | { type: "new"; machineProviderId: string; inputs?: Json };
    };
type Origin = {
  title?: string;
  visibility?: ThreadDetail["visibility"];
  lifecycleOwnerThreadId?: string;
  pluginMetadata?: Record<string, Json>;
};
export type SpawnThread = Origin &
  TurnInput & {
    environment: ThreadPlacement;
    providerId?: string;
    executionInputSources?: { providerId?: "explicit" | "client-preference" };
    sessionOptions?: Record<string, string | boolean>;
    parentThreadId?: string;
    parentNotifications?: ThreadDetail["parentNotifications"];
    sectionId?: string | null;
    pinned?: boolean;
    sendAt?: number;
    pluginSubmission?: { pluginId: string; data: Json };
  };
export type ForkThread = Origin & {
  sourceSeqEnd?: number;
  input?: TurnInput["input"];
  agentContextSeed?: (TurnInput["input"][number] & {
    visibility: "agent-only";
  })[];
  environment?: ThreadPlacement;
  permissionMode?: TurnExecution["permissionMode"];
};
export const ThreadCreation = defineService("threads/creation", {
  spawn:
    local<(projectId: string, input: SpawnThread) => Promise<ThreadDetail>>(),
  fork: local<
    (sourceThreadId: string, input?: ForkThread) => Promise<ThreadDetail>
  >(),
});
