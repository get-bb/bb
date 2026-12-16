import * as v from "valibot";
import { defineService, hook, method } from "./contract.js";
import { thread, host } from "./lifecycle-events.js";
import { queued, prompt } from "./message-lifecycle.js";
import { Threads } from "./threads.js";

const id = v.pipe(v.string(), v.nonEmpty());
const text = v.nullable(v.string());
const project = v.object({
  id,
  kind: v.picklist(["personal", "standard"]),
  name: v.string(),
  gitRemoteUrl: text,
  createdAt: v.number(),
  updatedAt: v.number(),
});
const selection = {
  machine: v.variant("type", [
    v.object({ type: v.literal("existing"), hostId: id }),
    v.object({
      type: v.literal("new"),
      machineProviderId: id,
      inputs: v.unknown(),
    }),
  ]),
  inputs: v.unknown(),
};
const placement = v.variant("kind", [
  v.object({ kind: v.literal("environment"), environmentId: id }),
  v.object({
    kind: v.literal("provider"),
    environmentProviderId: id,
    ...selection,
  }),
]);
const environment = v.object({
  id,
  name: text,
  projectId: id,
  hostId: id,
  path: text,
  additionalPaths: v.array(v.object({ path: v.string(), replaces: text })),
  isGitRepo: v.boolean(),
  isWorktree: v.boolean(),
  branchName: text,
  baseBranch: text,
  defaultBranch: text,
  mergeBaseBranch: text,
  status: v.picklist([
    "creating",
    "provisioning",
    "ready",
    "error",
    "destroyed",
  ]),
  statusMessage: text,
  environmentProviderId: text,
  lifecycle: v.object({
    phase: v.picklist(["active", "retiring", "teardown", "destroyed"]),
    retireAt: v.nullable(v.number()),
    teardown: v.nullable(
      v.object({
        status: v.picklist(["running", "failed", "removed"]),
        attempt: v.number(),
        needsRecovery: v.boolean(),
        message: v.optional(v.string()),
      }),
    ),
  }),
  hostLifecycle: v.picklist([
    "active",
    "removing",
    "cleanup-failed",
    "removed",
  ]),
  environmentProviderSelection: v.nullable(v.object(selection)),
  environmentProviderInstanceKey: text,
  managed: v.boolean(),
  heldBy: text,
  workspaceProvisionType: v.nullable(
    v.picklist(["unmanaged", "managed-worktree", "personal"]),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
});
const source = v.nullable(v.picklist(["explicit", "client-preference"]));
export const MessagePolicy = defineService("threads/dispatch", {
  beforeDispatch: hook({
    input: v.object({
      thread,
      project,
      environment: v.nullable(environment),
      host: v.nullable(host),
      environmentIntent: v.nullable(placement),
      input: v.object({ text: v.string(), blocks: v.array(prompt) }),
      requestedExecution: v.object({
        providerId: id,
        model: text,
        reasoningLevel: text,
        serviceTier: text,
        permissionMode: v.nullable(
          v.picklist(["accept-edits", "auto", "full"]),
        ),
      }),
      executionSources: v.object({
        providerId: source,
        model: source,
        reasoningLevel: source,
        serviceTier: source,
        permissionMode: source,
      }),
      attempt: v.picklist(["start-turn", "join-turn"]),
      initiator: v.picklist(["user", "agent", "system", "mixed"]),
      senderThreadId: text,
      origin: v.nullable(v.picklist(["app", "cli", "sdk", "plugin", "mixed"])),
      originPluginId: text,
      parentThreadId: text,
      queuedMessages: v.array(queued),
      submission: v.nullable(v.object({ pluginId: id, data: v.unknown() })),
    }),
    output: Threads.members.beforeDispatch.output,
  }),
  recheckQueue: method({ output: v.null() }),
});
